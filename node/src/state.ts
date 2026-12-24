/** Live node status, kept in memory, served on the local status port and written to state.json for `cusp-node status`. */
import type { AdmissionSummary } from "./admission";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import type { NodeLoad, ProviderStatus } from "@cusp/sdk/node-protocol";

import type { LinkState } from "./link";
import type { WindowSummary } from "./request-metrics";
import type { ServedEvent } from "./serve";
import { utcDay } from "./vouchers";

export interface Counters {
  requests: number;
  failed: number;
  promptTokens: number;
  completionTokens: number;
}

export interface RuntimeState {
  v: 1;
  pid: number;
  version: string;
  startedAt: number;
  updatedAt: number;
  api: string;
  provider: string;
  signer: string;
  engine: { kind: string; url: string; version: string | null };
  link: { phase: LinkState["phase"]; status: ProviderStatus | null; sessionId: string | null; gateway: string | null; connectedAt: number | null; connects: number; lastClose: LinkState["lastClose"]; nextAttemptAt: number | null };
  inflight: number;
  /** True while a graceful drain waits for in-flight requests. */
  draining?: boolean;
  /** Engine readiness as last told to the gateway: loading, ready or draining, and the cold-start time. */
  load?: NodeLoad;
  /** Latest admission result per model, from `GET /v1/node/admission`; null until the gateway serves it. */
  admission?: AdmissionSummary[] | null;
  capacity: number;
  models: { id: string; manifestRoot: string; quantization: string; engineModel: string }[];
  today: Counters & { day: string; earnedMicro: string };
  total: Counters & { earnedMicro: string; unsettledMicro: string };
  recent: ServedEvent[];
  /** Rolling serving metrics over the last requests (TTFT, gaps, decode speed, cache hits, goodput). */
  window?: WindowSummary;
  /** sha256 of the config file this node runs on; absent before 0.1.4, which reads its config only at start. */
  configDigest?: string | null;
  /** The config on disk that could not be used, when the node kept its previous one. */
  configRefused?: { digest: string | null; reason: string; at: number } | null;
  /** The engine's own load gauges, from its /metrics. */
  engineStats?: import("./engine-stats").EngineStats | null;
}

const zero = (): Counters => ({ requests: 0, failed: 0, promptTokens: 0, completionTokens: 0 });

export function emptyCounters(): Counters {
  return zero();
}

export function recordEvent(s: RuntimeState, e: ServedEvent, now = Date.now()): void {
  const day = utcDay(now);
  if (s.today.day !== day) s.today = { ...zero(), day, earnedMicro: "0" };
  for (const c of [s.today, s.total]) {
    if (e.ok) c.requests++;
    else c.failed++;
    c.promptTokens += e.promptTokens;
    c.completionTokens += e.completionTokens;
  }
  s.recent.unshift({ ...e, ttftMs: Math.round(e.ttftMs), latencyMs: Math.round(e.latencyMs) });
  s.recent.length = Math.min(s.recent.length, 20);
}

/** Carry today's and total counters over from the last run, so a restart does not zero them. */
export function previousCounters(path: string): Pick<RuntimeState, "today" | "total"> | null {
  try {
    if (!existsSync(path)) return null;
    const s = JSON.parse(readFileSync(path, "utf8")) as RuntimeState;
    return s.v === 1 ? { today: s.today, total: s.total } : null;
  } catch {
    return null;
  }
}

export function writeState(path: string, s: RuntimeState): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export function readState(path: string): RuntimeState | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as RuntimeState;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
