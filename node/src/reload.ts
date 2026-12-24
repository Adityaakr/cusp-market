/**
 * Config changes while a node is running. `cusp-node start` watches its own config file and, when it changes (`login`,
 * `init --force`, `models add`, `bench --apply`, an edit by hand), drains and comes back on the new settings inside the
 * same process. `cusp-node restart` asks for the same thing without a change. The commands wait for the node to say it
 * has taken the config (state.json `configDigest`), so none of them reports success while the node still runs the old one.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { NodeConfig } from "./config";
import type { NodeHome } from "./home";
import type { KeyFile } from "./keys";
import type { RunningNode } from "./runner";
import { pidAlive, readState, type RuntimeState } from "./state";
import { NODE_VERSION } from "./version";

/** What `runNode` is started with, read fresh from disk on every (re)start. */
export interface Loaded {
  config: NodeConfig;
  receiptKey: KeyFile;
}

const restartFile = (home: NodeHome) => join(home.dir, "restart-request");

export function configDigest(path: string): string | null {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}

/** The settings a running node uses. A change to anything else (the RPC, the wallet file) needs no reconnect. */
function live(l: Loaded): string {
  const c = l.config;
  return JSON.stringify([c.api, c.provider, l.receiptKey.publicKey, c.engine, c.gpuClass, c.capacity, c.models, c.statusPort]);
}

export interface SuperviseOptions {
  home: NodeHome;
  /** Read config and key; throws when they are not usable, and the running node is then left alone. */
  load: () => Loaded;
  /** Start a node on `l`. `previous` is the state of the one it replaces. */
  start: (l: Loaded, previous: RuntimeState | null) => RunningNode;
  drainMs: number;
  /** How often to look at the config file. Default 1 s. */
  pollMs?: number;
  log: (s: string) => void;
}

export interface Supervised {
  node: () => RunningNode;
  /** Stop for good: the first call drains, a second one cuts requests off. Resolves when the node has stopped. */
  shutdown: () => Promise<void>;
}

export function superviseNode(o: SuperviseOptions): Supervised {
  let digest = configDigest(o.home.config);
  let loaded = o.load();
  let used = live(loaded);
  let node = o.start(loaded, null);
  node.note({ configDigest: digest, configRefused: null });
  // A request left behind by a `restart` this process never saw has been honoured by starting.
  rmSync(restartFile(o.home), { force: true });

  let stopping = false;
  let reloading: Promise<void> | null = null;

  const replace = async (next: Loaded, why: string): Promise<void> => {
    o.log(`${why}: finishing ${node.server.count} request(s) in flight, then reconnecting`);
    const before = node.state();
    if (o.drainMs > 0) await node.drain(o.drainMs);
    else await node.stop();
    if (stopping) return;
    loaded = next;
    used = live(next);
    node = o.start(next, before);
    node.note({ configDigest: digest, configRefused: null });
  };

  const look = async (): Promise<void> => {
    const seen = configDigest(o.home.config);
    const asked = existsSync(restartFile(o.home));
    if ((seen === digest || seen === null) && !asked) return;
    if (asked) rmSync(restartFile(o.home), { force: true });
    const changed = seen !== null && seen !== digest;
    let next: Loaded;
    try {
      next = o.load();
    } catch (e) {
      // Keep serving on the old settings, and say why; the next change to the file is tried again.
      digest = seen;
      o.log(`the new config cannot be used, still running on the previous one: ${(e as Error).message}`);
      node.note({ configRefused: { digest: seen, reason: (e as Error).message, at: Date.now() } });
      return;
    }
    if (changed) digest = seen;
    if (!asked && live(next) === used) {
      loaded = next;
      return node.note({ configDigest: digest, configRefused: null });
    }
    const was = loaded.config.provider;
    await replace(next, asked ? "restart requested" : `config changed${was !== next.config.provider ? ` (provider ${was} is now ${next.config.provider})` : ""}`);
  };

  const timer = setInterval(() => {
    if (stopping || reloading) return;
    reloading = look()
      .catch((e: unknown) => o.log(`reload: ${(e as Error).message}`))
      .finally(() => (reloading = null));
  }, o.pollMs ?? 1000);

  let calls = 0;
  return {
    node: () => node,
    shutdown: async () => {
      calls++;
      stopping = true;
      clearInterval(timer);
      // A second call cuts off whatever a drain (this one's or a reload's) is still waiting for.
      if (calls > 1 || o.drainMs <= 0) return node.stop();
      await reloading;
      if (node.state().link.phase !== "stopped") await node.drain(o.drainMs);
    },
  };
}

/* ---------- the commands' side ---------- */

export type Applied =
  | { kind: "not-running" }
  /** The node runs on the new config; `state` is what it says now. */
  | { kind: "applied"; pid: number; state: RuntimeState }
  /** The node read the new config and refused it. */
  | { kind: "refused"; pid: number; reason: string }
  /** A node from before 0.1.4, which reads its config only when it starts. */
  | { kind: "too-old"; pid: number; version: string }
  | { kind: "timeout"; pid: number };

/** The node running from this home, if any. */
export function runningNode(home: NodeHome): RuntimeState | null {
  const s = readState(home.state);
  return s && s.link.phase !== "stopped" && s.pid !== process.pid && pidAlive(s.pid) ? s : null;
}

const settled = (s: RuntimeState) => s.link.phase === "connected" || s.link.phase === "backoff";

async function waitFor(home: NodeHome, pid: number, done: (s: RuntimeState) => Applied | null, timeoutMs: number): Promise<Applied> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 200));
    const s = readState(home.state);
    const r = s ? done(s) : null;
    if (r) return r;
    if (!pidAlive(pid)) return { kind: "not-running" };
  }
  return { kind: "timeout", pid };
}

/** After a command wrote the config: wait until the running node, if there is one, has taken it. */
export async function applyConfig(home: NodeHome, timeoutMs = 45_000): Promise<Applied> {
  const s = runningNode(home);
  if (!s) return { kind: "not-running" };
  if (s.configDigest === undefined) return { kind: "too-old", pid: s.pid, version: s.version };
  const want = configDigest(home.config);
  return waitFor(
    home,
    s.pid,
    (x) => {
      if (x.configRefused && x.configRefused.digest === want) return { kind: "refused", pid: s.pid, reason: x.configRefused.reason };
      return x.configDigest === want && settled(x) ? { kind: "applied", pid: s.pid, state: x } : null;
    },
    timeoutMs,
  );
}

/** Ask the running node to drain and start again in place. */
export async function requestRestart(home: NodeHome, timeoutMs = 45_000): Promise<Applied> {
  const s = runningNode(home);
  if (!s) return { kind: "not-running" };
  if (s.configDigest === undefined) return { kind: "too-old", pid: s.pid, version: s.version };
  const askedAt = Date.now();
  writeFileSync(restartFile(home), `${askedAt}\n`, { mode: 0o600 });
  return waitFor(
    home,
    s.pid,
    (x) => {
      if (x.configRefused && x.configRefused.at >= askedAt) return { kind: "refused", pid: s.pid, reason: x.configRefused.reason };
      return x.startedAt > s.startedAt && settled(x) ? { kind: "applied", pid: s.pid, state: x } : null;
    },
    timeoutMs,
  );
}

/** One line on what happened to the running node; null when none is running, so the caller says what comes next. */
export function appliedLine(a: Applied, did = "took the new settings"): string | null {
  switch (a.kind) {
    case "not-running":
      return null;
    case "applied": {
      const l = a.state.link;
      const at = l.phase === "connected" ? `connected as provider ${a.state.provider}, gateway status ${l.status}` : `it is still reaching the gateway${l.lastClose?.reason ? ` (${l.lastClose.reason})` : ""}; see cusp-node status`;
      return `the running node (pid ${a.pid}) ${did}: ${at}`;
    }
    case "refused":
      return `the running node (pid ${a.pid}) could not use the new config and still runs on the previous one: ${a.reason}`;
    case "too-old":
      return `the running node (pid ${a.pid}, version ${a.version}) still uses the old settings: it reads them only when it starts. Run cusp-node restart, or stop it and run cusp-node start (${NODE_VERSION} takes changes while it runs)`;
    case "timeout":
      return `the running node (pid ${a.pid}) has not confirmed the change yet; it may still be finishing requests. Check cusp-node status, or run cusp-node restart`;
  }
}
