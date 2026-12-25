/**
 * Serves `req` frames: streams each request to the local engine, relays its chunks in batches, honours `cancel` and
 * the deadline, and finishes with a signed receipt carrying the engine's own usage.
 */
import type { ErrorFrame, NodeToGatewayFrame, RequestFrame } from "@cusp/sdk/node-protocol";
import type { Ed25519Seed } from "@cusp/sdk/receipt-v1";

import { Assembler } from "./assemble";
import { ChunkBatcher } from "./batcher";
import { engineUrls, type NodeConfig, type ServedModel } from "./config";
import { engineBody, streamChat, textOnly } from "./engines/adapters";
import { EngineError, type EngineKind, type Fetch } from "./engines/types";
import { requestMetrics, type RequestMetrics } from "./request-metrics";
import { signedReceipt } from "./receipt";

export interface ServedEvent {
  id: string;
  model: string;
  ok: boolean;
  code?: string;
  promptTokens: number;
  completionTokens: number;
  ttftMs: number;
  latencyMs: number;
  /** Present for requests that streamed (successful or not). */
  metrics?: RequestMetrics;
}

export interface RequestServerOptions {
  config: Pick<NodeConfig, "provider" | "engine" | "gpuClass" | "capacity" | "models">;
  receiptKey: Ed25519Seed & { publicKey: string };
  send: (f: NodeToGatewayFrame) => void;
  fetch?: Fetch;
  onEvent?: (e: ServedEvent) => void;
  log?: (s: string) => void;
}

interface Inflight {
  ac: AbortController;
  cancelled: boolean;
  batcher: ChunkBatcher;
}

export class RequestServer {
  private inflight = new Map<string, Inflight>();
  /** Set by a graceful drain: new requests are refused (retryable), in-flight ones finish. */
  draining = false;
  /** Engine replicas: in-flight count per URL, and the ones the health check found down. */
  private perUrl = new Map<string, number>();
  private down = new Set<string>();

  constructor(private readonly o: RequestServerOptions) {}

  get count(): number {
    return this.inflight.size;
  }

  /** Replicas that answer, as last reported by the health check. */
  get upUrls(): string[] {
    return engineUrls(this.o.config.engine).filter((u) => !this.down.has(u));
  }

  /** Capacity scaled to the replicas that are up. */
  get effectiveCapacity(): number {
    const all = engineUrls(this.o.config.engine).length;
    const up = this.upUrls.length;
    return up === all ? this.o.config.capacity : Math.floor((this.o.config.capacity * up) / all);
  }

  setReplicaUp(url: string, up: boolean): void {
    if (up) this.down.delete(url);
    else this.down.add(url);
  }

  /** The replica with the fewest requests in flight. */
  private pick(): string | null {
    let best: string | null = null;
    for (const u of this.upUrls) if (best === null || (this.perUrl.get(u) ?? 0) < (this.perUrl.get(best) ?? 0)) best = u;
    return best;
  }

  /** Abort one request (gateway `cancel`). Nothing more is sent for it except a final `error` with code `cancelled`. */
  cancel(id: string): void {
    const r = this.inflight.get(id);
    if (!r) return;
    r.cancelled = true;
    r.batcher.discard();
    r.ac.abort(new Error("cancelled by the gateway"));
  }

  /** Abort everything, e.g. when the gateway connection drops: the gateway fails those requests over. */
  cancelAll(): void {
    for (const id of [...this.inflight.keys()]) this.cancel(id);
  }

  handle(f: RequestFrame): Promise<void> {
    const fail = (status: number, code: string, message: string, retryable: boolean) => this.o.send({ t: "error", id: f.id, status, code, message, retryable } satisfies ErrorFrame);
    if (typeof f.id !== "string" || !f.id || !f.body || typeof f.body !== "object") return Promise.resolve();
    if (this.inflight.has(f.id)) {
      fail(409, "duplicate_request", "a request with this id is already in flight", false);
      return Promise.resolve();
    }
    const model = this.o.config.models.find((m) => m.id === f.body.model);
    if (!model) {
      fail(404, "model_not_served", `this node does not serve ${String(f.body.model)}`, true);
      return Promise.resolve();
    }
    if (!textOnly(f.body)) {
      fail(400, "unsupported_content", "this node serves text messages only", false);
      return Promise.resolve();
    }
    if (this.draining) {
      fail(503, "node_draining", "the node is shutting down", true);
      return Promise.resolve();
    }
    if (!this.upUrls.length) {
      fail(503, "engine_unreachable", "no engine replica answers", true);
      return Promise.resolve();
    }
    if (this.inflight.size >= Math.max(1, this.effectiveCapacity)) {
      fail(503, "node_busy", "the node is at capacity", true);
      return Promise.resolve();
    }
    return this.run(f, model);
  }

  private async run(f: RequestFrame, model: ServedModel): Promise<void> {
    const { config, receiptKey } = this.o;
    const ac = new AbortController();
    const deadlineMs = Number.isFinite(f.deadlineMs) && f.deadlineMs > 0 ? f.deadlineMs : 120_000;
    const timer = setTimeout(() => ac.abort(new Error("deadline")), deadlineMs);
    const batcher = new ChunkBatcher((data) => this.o.send({ t: "chunks", id: f.id, data }));
    const entry: Inflight = { ac, cancelled: false, batcher };
    this.inflight.set(f.id, entry);
    const url = this.pick() ?? config.engine.url;
    this.perUrl.set(url, (this.perUrl.get(url) ?? 0) + 1);
    const asm = new Assembler();
    // Wall clock for the signed timing, monotonic clock for the durations measured from it.
    const receivedAt = Date.now();
    const started = performance.now();
    let ttft: number | null = null;
    const outputAt: number[] = [];
    const event = (ok: boolean, code?: string, metrics?: RequestMetrics): ServedEvent => ({
      id: f.id,
      model: model.id,
      ok,
      code,
      promptTokens: asm.usage?.prompt_tokens ?? 0,
      completionTokens: asm.usage?.completion_tokens ?? 0,
      ttftMs: ttft ?? 0,
      latencyMs: performance.now() - started,
      ...(metrics ? { metrics } : {}),
    });
    try {
      const body = engineBody(f.body, model.engineModel, config.engine.kind as EngineKind);
      for await (const item of streamChat(url, body, ac.signal, this.o.fetch)) {
        if (entry.cancelled) break;
        if (asm.push(item.chunk)) {
          const at = performance.now() - started;
          outputAt.push(at);
          if (ttft === null) ttft = at;
        }
        batcher.push(item.raw);
      }
      if (entry.cancelled) throw new Error("cancelled");
      batcher.flush();
      if (!asm.usage || typeof asm.usage.completion_tokens !== "number" || typeof asm.usage.prompt_tokens !== "number") {
        throw new EngineError("the engine sent no usage; enable stream usage (stream_options.include_usage) on the engine", 502, "engine_no_usage", asm.chunks === 0);
      }
      const latencyMs = performance.now() - started;
      const last = outputAt.length ? outputAt[outputAt.length - 1]! : null;
      const receipt = signedReceipt(receiptKey, {
        requestId: f.id,
        provider: config.provider,
        signer: receiptKey.publicKey,
        model,
        engine: config.engine.kind,
        engineVersion: config.engine.version,
        gpuClass: config.gpuClass,
        body: f.body,
        response: asm.assembled(),
        usage: asm.usage,
        timings: asm.timings,
        ttftMs: ttft ?? latencyMs,
        latencyMs,
        // The same rounding as the receipt's ttftMs, so first token minus received is exactly ttftMs.
        timing: { receivedAt, firstTokenAt: ttft === null ? null : receivedAt + Math.max(0, Math.round(ttft)), lastTokenAt: last === null ? null : receivedAt + Math.max(0, Math.round(last)) },
        servedAt: Date.now(),
        offerVersion: f.offerVersion,
      });
      const metrics = requestMetrics(outputAt, latencyMs, asm.usage);
      // `metrics` is an unsigned extension of the done frame for routing hints; the signed numbers are in the receipt.
      this.o.send({ t: "done", id: f.id, receipt, metrics } as NodeToGatewayFrame);
      this.o.onEvent?.(event(true, undefined, metrics));
    } catch (e) {
      batcher.discard();
      const err = e as Error;
      let frame: Omit<ErrorFrame, "t" | "id">;
      if (entry.cancelled) frame = { status: 499, code: "cancelled", message: "cancelled by the gateway", retryable: false };
      else if (ac.signal.aborted) frame = { status: 504, code: "deadline", message: `no answer within ${deadlineMs} ms`, retryable: false };
      else if (err instanceof EngineError) frame = { status: err.status, code: err.code, message: err.message.slice(0, 300), retryable: err.retryable && asm.chunks === 0 };
      else frame = { status: 502, code: "engine_error", message: String(err.message ?? err).slice(0, 300), retryable: asm.chunks === 0 };
      this.o.send({ t: "error", id: f.id, ...frame });
      this.o.onEvent?.(event(false, frame.code));
      this.o.log?.(`request ${f.id} failed: ${frame.code} ${frame.message}`);
    } finally {
      clearTimeout(timer);
      this.inflight.delete(f.id);
      this.perUrl.set(url, Math.max(0, (this.perUrl.get(url) ?? 1) - 1));
    }
  }
}
