/** `cusp-node start`: wires the gateway link, the request server, vouchers and live status together. */
import type { Server } from "node:http";

import { makeHello, type NodeInfo, type NodeLoad, type NodeStats, type NodeToGatewayFrame } from "@cusp/sdk/node-protocol";

import { pullAdmission, summarize } from "./admission";
import { cosign } from "./cosign";
import { announcedModels, connectUrl, engineUrls, type NodeConfig } from "./config";
import { scrapeEngineStats, type EngineStats } from "./engine-stats";
import { keepModelLoaded, probeEngine } from "./engines/adapters";
import type { EngineKind, Fetch } from "./engines/types";
import type { NodeHome } from "./home";
import { nextSteps } from "./dashboard";
import type { KeyFile } from "./keys";
import { GatewayLink } from "./link";
import { Metrics, startHealthServer } from "./metrics";
import { phoneGate, readPhoneConditions, type PhoneConditions } from "./phone";
import { MetricsWindow } from "./request-metrics";
import { RequestServer, type ServedEvent } from "./serve";
import { emptyCounters, previousCounters, recordEvent, writeState, type RuntimeState } from "./state";
import { startStatusServer } from "./status-server";
import { NODE_VERSION } from "./version";
import { utcDay, VoucherStore } from "./vouchers";
import { pullVoucher } from "./voucher-pull";

export interface RunOptions {
  config: NodeConfig;
  receiptKey: KeyFile;
  home: NodeHome | null;
  WebSocketImpl?: typeof WebSocket;
  fetch?: Fetch;
  log?: (s: string) => void;
  onEvent?: (e: ServedEvent) => void;
  /** How often to check that the engine still answers; 0 disables, and the engine is then assumed ready. */
  engineCheckMs?: number;
  /** How often to check while the engine is loading. Default 2 s. */
  loadingCheckMs?: number;
  /** Unix ms the machine or container began starting, for the cold-start time. Default: $CUSP_BOOT_AT, else now. */
  bootAt?: number;
  /** How often to read the engine's /metrics gauges (running, waiting, KV use) for status frames; 0 disables. Default 10 s. */
  engineStatsMs?: number;
  /** How often to fetch admission and canary results while connected; 0 disables. Default 10 minutes. */
  admissionCheckMs?: number;
  initialBackoffMs?: number;
  /** The engine's cold start as measured before a reload in this process: a warm engine must not report a new one. */
  coldStartMs?: number | null;
  /** Serve `/metrics`, `/healthz` and `/readyz` at this port. Default $CUSP_HEALTH_PORT, else off. */
  healthPort?: number;
  /** Battery and Wi-Fi on a phone node (default: Termux:API); only read when the config has a phone policy. */
  phoneConditions?: () => Promise<PhoneConditions>;
}

export interface RunningNode {
  link: GatewayLink;
  server: RequestServer;
  vouchers: VoucherStore;
  state: () => RuntimeState;
  /** Add to the live state and write it out now. */
  note: (p: Partial<RuntimeState>) => void;
  /**
   * Graceful drain: withdraw every model and advertise capacity 0 so the gateway routes nothing new here, refuse
   * anything that still arrives (503 `node_draining`, retryable), wait for in-flight requests up to `timeoutMs`, then
   * stop. Resolves with the number of requests cut off at the deadline.
   */
  drain: (timeoutMs?: number) => Promise<number>;
  stop: () => Promise<void>;
}

export function runNode(o: RunOptions): RunningNode {
  const { config, receiptKey } = o;
  const log = o.log ?? (() => undefined);
  const vouchers = new VoucherStore(o.home?.vouchers ?? null);
  const prev = o.home ? previousCounters(o.home.state) : null;
  const day = utcDay();
  const checkEvery = o.engineCheckMs ?? 30_000;
  // Until a probe answers, assume the engine is still loading: announcing a model that is not loaded gets requests failed.
  let engineUp = !checkEvery;
  const startedAt = Date.now();
  const envBoot = Number(process.env.CUSP_BOOT_AT);
  const bootAt = o.bootAt ?? (envBoot > startedAt - 86_400_000 && envBoot <= startedAt ? envBoot : startedAt);
  let engineSince = bootAt;
  let coldStartMs: number | null = o.coldStartMs ?? null;

  const s: RuntimeState = {
    v: 1,
    pid: process.pid,
    version: NODE_VERSION,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    api: config.api,
    provider: config.provider,
    signer: receiptKey.publicKey,
    engine: { kind: config.engine.kind, url: config.engine.url, version: config.engine.version },
    link: { phase: "stopped", status: null, sessionId: null, gateway: null, connectedAt: null, connects: 0, lastClose: null, nextAttemptAt: null },
    inflight: 0,
    capacity: config.capacity,
    models: config.models.map((m) => ({ id: m.id, manifestRoot: m.manifestRoot, quantization: m.quantization, engineModel: m.engineModel })),
    today: prev?.today.day === day ? prev.today : { ...emptyCounters(), day, earnedMicro: "0" },
    total: prev?.total ?? { ...emptyCounters(), earnedMicro: "0", unsettledMicro: "0" },
    recent: [],
  };

  const window = new MetricsWindow();
  let dirty = true;
  const flush = () => {
    s.updatedAt = Date.now();
    s.inflight = server.count;
    s.today.earnedMicro = vouchers.earnedToday().toString();
    s.total.earnedMicro = vouchers.total().toString();
    s.total.unsettledMicro = vouchers.unsettled().toString();
    if (o.home && dirty) {
      try {
        writeState(o.home.state, s);
      } catch (e) {
        log(`could not write state: ${(e as Error).message}`);
      }
    }
    dirty = false;
  };
  const stateTimer = setInterval(flush, 1000);

  const info = (): NodeInfo => ({ version: NODE_VERSION, engine: config.engine.kind, engineVersion: config.engine.version, gpuClass: config.gpuClass, capacity: config.capacity, models: engineUp ? announcedModels(config) : [], load: load(), features: ["cosign"] });
  const load = (): NodeLoad => ({
    phase: server.draining ? "draining" : engineUp ? "ready" : "loading",
    since: engineSince,
    coldStartMs,
    pending: engineUp || server.draining ? [] : announcedModels(config),
  });

  // Engine load gauges from its /metrics (engines that export them), refreshed every `statsEvery` ms.
  const statsEvery = o.engineStatsMs ?? 10_000;
  let engineStats: EngineStats | null = null;
  let statsTimer: ReturnType<typeof setInterval> | null = null;
  const scrapeStats = async () => {
    if (!engineUp) return;
    const next = await scrapeEngineStats(engineUrls(config.engine), o.fetch);
    const changed = !!next && (!engineStats || next.running !== engineStats.running || next.waiting !== engineStats.waiting || Math.abs((next.kvUsage ?? 0) - (engineStats.kvUsage ?? 0)) >= 0.05);
    engineStats = next;
    s.engineStats = next;
    if (changed && link.state.phase === "connected") sendStatus();
  };
  if (statsEvery > 0 && ["vllm", "sglang", "llama.cpp"].includes(config.engine.kind)) statsTimer = setInterval(() => void scrapeStats(), statsEvery);

  let lastStatusSent = 0;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const sendStatus = (withModels = false) => {
    const go = () => {
      statusTimer = null;
      lastStatusSent = Date.now();
      // The engine's own load gauges (unsigned, for routing): only fresh ones, and only when it reports both counts.
      const es = engineStats && Date.now() - engineStats.at < 3 * statsEvery && engineStats.running !== null && engineStats.waiting !== null ? engineStats : null;
      const stats: { stats?: NodeStats } = es ? { stats: { running: es.running!, waiting: es.waiting!, kvUsage: es.kvUsage, at: es.at } } : {};
      const f: NodeToGatewayFrame = { t: "status", inflight: server.count, capacity: server.draining ? 0 : server.effectiveCapacity, ...(withModels ? { models: server.draining ? [] : info().models, load: load() } : {}), ...stats };
      link.send(f);
    };
    if (withModels) return go();
    if (statusTimer) return;
    statusTimer = setTimeout(go, Math.max(0, 1000 - (Date.now() - lastStatusSent)));
  };

  const metrics = new Metrics(config.models.map((m) => m.id));
  const server: RequestServer = new RequestServer({
    config,
    receiptKey,
    send: (f) => {
      link.send(f);
      if (f.t === "done" || f.t === "error") sendStatus();
    },
    fetch: o.fetch,
    log,
    onEvent: (e) => {
      recordEvent(s, e);
      metrics.record(e);
      // The engine may have just died: look now, not at the next check, so the gateway stops routing here.
      if (!e.ok && e.code?.startsWith("engine_") && engineTimer) {
        clearTimeout(engineTimer);
        engineTimer = null;
        void checkEngine();
      }
      window.add(e.ok, e.metrics ?? null);
      s.window = window.summary();
      dirty = true;
      o.onEvent?.(e);
    },
  });

  let admissionNoted = "";
  const refreshAdmission = () => {
    pullAdmission(config.api, config.provider, receiptKey, o.fetch)
      .then((reports) => {
        s.admission = summarize(reports);
        dirty = true;
        const note = s.admission.map((a) => `${a.model} ${a.passed ? "passed" : `failed (${a.failed.join(", ")})`}`).join("; ");
        if (note && note !== admissionNoted) log(`admission: ${note}. Details: cusp-node checks`);
        admissionNoted = note;
      })
      .catch(() => undefined);
  };
  const admissionEvery = o.admissionCheckMs ?? 600_000;
  const admissionTimer = admissionEvery ? setInterval(() => link.state.phase === "connected" && refreshAdmission(), admissionEvery) : null;

  const link: GatewayLink = new GatewayLink({
    url: connectUrl(config.api, receiptKey.publicKey),
    hello: () => makeHello(receiptKey, config.provider, info()),
    WebSocketImpl: o.WebSocketImpl,
    initialBackoffMs: o.initialBackoffMs,
    log,
    onDown: () => server.cancelAll(),
    onState: (ls) => {
      const was = s.link.phase;
      s.link = { phase: ls.phase, status: ls.welcome?.status ?? null, sessionId: ls.welcome?.sessionId ?? null, gateway: ls.welcome?.gateway ?? null, connectedAt: ls.connectedAt, connects: ls.connects, lastClose: ls.lastClose, nextAttemptAt: ls.nextAttemptAt };
      dirty = true;
      // Phase changes reach state.json at once, so `status` never shows a stale link.
      if (ls.phase !== was) flush();
      if (ls.phase === "connected" && was !== "connected") {
        log(`connected to ${config.api} as ${receiptKey.publicKey} (provider ${config.provider}); gateway says ${ls.welcome?.status}`);
        if (ls.welcome?.status === "unregistered") log(`this provider is not registered on chain yet, so it gets test requests only. Next steps: ${nextSteps(config, receiptKey.publicKey)}`);
        refreshAdmission();
        // Catch up on a voucher sent while this node was offline.
        const gateway = ls.welcome?.gateway ?? null;
        pullVoucher(config.api, config.provider, receiptKey, o.fetch)
          .then((v) => {
            if (!v) return;
            const why = vouchers.accept(v, gateway);
            if (!why) dirty = true;
            else if (!/backwards/.test(why)) log(`refused the pulled voucher: ${why}`);
          })
          .catch(() => undefined);
      }
    },
    onFrame: (f) => {
      switch (f.t) {
        case "req":
          void server.handle(f);
          sendStatus();
          return;
        case "cancel":
          server.cancel(f.id);
          return;
        case "voucher": {
          const why = vouchers.accept(f, link.state.welcome?.gateway ?? null);
          if (why) log(`refused a voucher on ${f.channel}: ${why}`);
          else dirty = true;
          return;
        }
        case "cosign": {
          const r = cosign(f, config.provider, receiptKey);
          log(r.signature ? "signed the registration of this node's receipt key; the provider wallet signs next" : `refused to sign a transaction from the gateway: ${r.error}`);
          link.send(r);
          return;
        }
        case "provider":
          if (s.link.status !== f.status) log(`provider status is now ${f.status}${f.status === "unregistered" ? "" : " (no restart needed)"}`);
          s.link.status = f.status;
          if (link.state.welcome) link.state.welcome.status = f.status;
          dirty = true;
          refreshAdmission();
          return;
        case "warm": {
          const m = config.models.find((x) => x.id === f.model);
          if (m && engineUp && !server.draining) void keepModelLoaded(config.engine.url, config.engine.kind as EngineKind, m.engineModel, f.until - Date.now(), o.fetch);
          return;
        }
        default:
          return;
      }
    },
  });

  // While the engine is loading, or if it stops answering, the models are withdrawn so the gateway routes nothing here;
  // they are announced as soon as it answers. With replicas, a dead one is routed around and the advertised capacity
  // shrinks; the models are withdrawn only when none answers.
  let stopped = false;
  let engineTimer: ReturnType<typeof setTimeout> | null = null;
  const urls = engineUrls(config.engine);
  const replicaUp = new Map(urls.map((u) => [u, true]));
  let phoneWhy: string | null = null;
  const checkEngine = async (first = false): Promise<void> => {
    engineTimer = null; // null while a check runs, so a burst of failures starts one check, not many
    const probes = await Promise.all(urls.map((u) => probeEngine(u, config.engine.kind as EngineKind, o.fetch).catch(() => null)));
    if (stopped) return;
    let replicasChanged = false;
    probes.forEach((p, k) => {
      const ok = !!p && config.models.every((m) => p.models.some((x) => x.name === m.engineModel));
      if (ok !== replicaUp.get(urls[k]!)) {
        replicaUp.set(urls[k]!, ok);
        server.setReplicaUp(urls[k]!, ok);
        replicasChanged = true;
        if (urls.length > 1 && engineUp) log(ok ? `engine replica ${urls[k]} is back` : `engine replica ${urls[k]} stopped answering; routing around it`);
      }
    });
    // A phone also needs to be charging, on Wi-Fi and cool enough; while it is not, it serves nothing new.
    let gate: { ok: boolean; reason: string } | null = null;
    if (config.phone) {
      gate = phoneGate(config.phone, await (o.phoneConditions ?? (() => readPhoneConditions()))().catch(() => ({ charging: null, batteryPercent: null, batteryTempC: null, wifi: null })));
      if (stopped) return;
      if (gate.reason !== phoneWhy) {
        if (!gate.ok) log(`phone: not serving: ${gate.reason}; models withdrawn until that changes`);
        else if (phoneWhy !== null) log(`phone: serving again (${gate.reason})`);
        phoneWhy = gate.reason;
      }
    }
    const up = [...replicaUp.values()].some(Boolean) && (gate?.ok ?? true);
    const p = probes.find((x) => x?.version) ?? null;
    if (up !== engineUp) {
      engineUp = up;
      engineSince = Date.now();
      // A config written before the engine was up (`init --expect`) learns the version here; receipts name it.
      if (p?.version) config.engine.version = s.engine.version = p.version;
      if (up && coldStartMs === null) {
        coldStartMs = engineSince - bootAt;
        log(`engine ready after ${(coldStartMs / 1000).toFixed(1)} s; announcing models`);
      } else if (gate && !gate.ok && !up) {
        /* the phone gate shut: said above */
      } else log(up ? "engine ready; announcing models" : `engine at ${urls.join(", ")} stopped answering; withdrawing models`);
      s.load = load();
      s.capacity = server.effectiveCapacity;
      dirty = true;
      sendStatus(true);
    } else if (replicasChanged && up) {
      s.capacity = server.effectiveCapacity;
      dirty = true;
      sendStatus(true);
    } else if (first && !(gate && !gate.ok)) log(`engine at ${config.engine.url} is still loading; the gateway routes nothing here until it answers`);
    // A shut phone gate is checked at the normal pace: the engine is fine, and Termux:API is slow to ask.
    engineTimer = setTimeout(() => void checkEngine(), up || (gate && !gate.ok) ? checkEvery : Math.min(checkEvery, o.loadingCheckMs ?? 2_000));
  };

  let statusServer: Server | null = null;
  try {
    statusServer = startStatusServer(config.statusPort, config, () => {
      s.inflight = server.count;
      return s;
    }, log);
  } catch (e) {
    log(`status server disabled: ${(e as Error).message}`);
  }

  const healthServer = startHealthServer(o.healthPort ?? (Number(process.env.CUSP_HEALTH_PORT) || 0), metrics, () => {
    s.inflight = server.count;
    return s;
  }, log);

  s.load = load();
  // The first probe runs before dialling, so the hello already says whether this node can serve.
  if (checkEvery) void checkEngine(true).then(() => !stopped && link.start());
  else link.start();

  const stop = async () => {
    stopped = true;
    link.stop();
    server.cancelAll();
    clearInterval(stateTimer);
    if (engineTimer) clearTimeout(engineTimer);
    if (admissionTimer) clearInterval(admissionTimer);
    if (statusTimer) clearTimeout(statusTimer);
    if (statsTimer) clearInterval(statsTimer);
    dirty = true;
    s.link.phase = "stopped";
    flush();
    // Idle keep-alive connections would hold the ports, and a reload needs them back.
    healthServer?.closeAllConnections?.();
    statusServer?.closeAllConnections?.();
    await new Promise<void>((r) => (healthServer ? healthServer.close(() => r()) : r()));
    await new Promise<void>((r) => (statusServer ? statusServer.close(() => r()) : r()));
  };

  const drain = async (timeoutMs = 30_000): Promise<number> => {
    if (!server.draining) {
      server.draining = true;
      s.draining = true;
      engineSince = Date.now();
      s.load = load();
      dirty = true;
      flush();
      sendStatus(true);
      log(`draining: no new requests; waiting up to ${Math.round(timeoutMs / 1000)} s for ${server.count} in flight`);
    }
    const until = Date.now() + timeoutMs;
    while (server.count > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    const cut = server.count;
    if (cut) log(`drain deadline: cutting off ${cut} request(s)`);
    await stop();
    return cut;
  };

  const note = (p: Partial<RuntimeState>) => {
    Object.assign(s, p);
    dirty = true;
    flush();
  };

  return { link, server, vouchers, state: () => s, note, drain, stop };
}
