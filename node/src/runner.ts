/** `cusp-node start`: wires the gateway link, the request server, vouchers and live status together. */
import type { Server } from "node:http";

import { makeHello, type NodeInfo, type NodeToGatewayFrame } from "@cusp/sdk/node-protocol";

import { pullAdmission, summarize } from "./admission";
import { announcedModels, connectUrl, type NodeConfig } from "./config";
import { probeEngine } from "./engines/adapters";
import type { EngineKind, Fetch } from "./engines/types";
import type { NodeHome } from "./home";
import type { KeyFile } from "./keys";
import { GatewayLink } from "./link";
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
  /** How often to check that the engine still answers; 0 disables. */
  engineCheckMs?: number;
  /** How often to fetch admission and canary results while connected; 0 disables. Default 10 minutes. */
  admissionCheckMs?: number;
  initialBackoffMs?: number;
}

export interface RunningNode {
  link: GatewayLink;
  server: RequestServer;
  vouchers: VoucherStore;
  state: () => RuntimeState;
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
  let engineUp = true;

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

  const info = (): NodeInfo => ({ version: NODE_VERSION, engine: config.engine.kind, engineVersion: config.engine.version, gpuClass: config.gpuClass, capacity: config.capacity, models: engineUp ? announcedModels(config) : [] });

  let lastStatusSent = 0;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const sendStatus = (withModels = false) => {
    const go = () => {
      statusTimer = null;
      lastStatusSent = Date.now();
      const f: NodeToGatewayFrame = { t: "status", inflight: server.count, capacity: server.draining ? 0 : config.capacity, ...(withModels ? { models: server.draining ? [] : info().models } : {}) };
      link.send(f);
    };
    if (withModels) return go();
    if (statusTimer) return;
    statusTimer = setTimeout(go, Math.max(0, 1000 - (Date.now() - lastStatusSent)));
  };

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
        if (ls.welcome?.status === "unregistered") log("this provider is not registered on chain yet: the gateway routes it canaries only. Run `cusp-node register` when ready.");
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
        default:
          return;
      }
    },
  });

  // If the engine stops answering, withdraw the models so the gateway stops routing here; announce them again when it is back.
  const checkEvery = o.engineCheckMs ?? 30_000;
  const engineTimer = checkEvery
    ? setInterval(async () => {
        const p = await probeEngine(config.engine.url, config.engine.kind as EngineKind, o.fetch).catch(() => null);
        const up = !!p && config.models.every((m) => p.models.some((x) => x.name === m.engineModel));
        if (up !== engineUp) {
          engineUp = up;
          log(up ? "engine is back; announcing models again" : `engine at ${config.engine.url} stopped answering; withdrawing models`);
          sendStatus(true);
        }
      }, checkEvery)
    : null;

  let statusServer: Server | null = null;
  try {
    statusServer = startStatusServer(config.statusPort, config, () => {
      s.inflight = server.count;
      return s;
    }, log);
  } catch (e) {
    log(`status server disabled: ${(e as Error).message}`);
  }

  link.start();

  const stop = async () => {
    link.stop();
    server.cancelAll();
    clearInterval(stateTimer);
    if (engineTimer) clearInterval(engineTimer);
    if (admissionTimer) clearInterval(admissionTimer);
    if (statusTimer) clearTimeout(statusTimer);
    dirty = true;
    s.link.phase = "stopped";
    flush();
    await new Promise<void>((r) => (statusServer ? statusServer.close(() => r()) : r()));
  };

  const drain = async (timeoutMs = 30_000): Promise<number> => {
    if (!server.draining) {
      server.draining = true;
      s.draining = true;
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

  return { link, server, vouchers, state: () => s, drain, stop };
}
