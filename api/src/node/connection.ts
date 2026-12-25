/**
 * ProviderConnection: one Durable Object per provider node, keyed by the node's receipt key (docs/spec.md section 5).
 *
 * The node dials out and holds a WebSocket here (hibernatable). The Worker hands each routed request to `/serve`.
 * The object sends a `req` frame, streams the node's chunks back to the buyer, reassembles the answer, checks the
 * node's signed receipt against the bytes it relayed, bills the buyer's account, countersigns, and records the
 * request.
 */
import { DurableObject } from "cloudflare:workers";
import { verifyHello, parseFrame, type DoneFrame, type CosignedFrame, type ErrorFrame, type GatewayToNodeFrame, type HelloFrame, type VoucherFrame, type NodeInfo, type NodeLoad, type NodeModel, type NodeToGatewayFrame, type ProviderStatus, type RequestFrame } from "@cusp/sdk/node-protocol";
import { countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, signTimingStatement, verifyReceiptV1, type Countersignature, type HashedRequest, type ReceiptV1, type SignedReceiptV1, type TimingStatement } from "@cusp/sdk/receipt-v1";

import { chainProvider, chainWatchMs, gatewayStatus, latestProviderTx, offerFor, syncRegistry, type RegistryEnv } from "../chain/registry";
import { claim, publishProblem } from "../catalog/community";
import { acceptedManifest, findModel } from "../catalog/models";
import { StreamAssembler } from "../chat/assemble";
import { fees as feesOf, hexSeed, houseProviders, type Env } from "../env";
import type { Hold } from "../payments/types";
import { builtinNode, normalizeEvent, sseEvents, upstreamBody, WORKERS_AI_MODELS, WORKERS_AI_UPSTREAM, type BuiltinNode } from "../house/workers-ai";
import { buyerCost, estimatePromptTokens, providerCost, type OfferPrice } from "../pricing";
import { LOAD_SLOWDOWN } from "../routing/expected";
import { reservationId } from "../verifier/probation-cap";
import { offerTerms } from "../verifier/routes";
import { countRequest } from "../network";
import { doStorage } from "../payments/ledger";
import { useNonceIn } from "../payments/storage";
import { isPubkey } from "../auth/tokens";
import { serverTiming, type Span } from "../spans";
import { TRAFFIC_SQL, type Traffic } from "../traffic";
import { buyerChunk, buyerUsage, cleanError, cleanLoad, cleanNodeInfo, cleanText, isChunk, payableShare, plausibleUsage, relayLimit } from "./untrusted";

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 20_000;
const NONCE_TTL_MS = 10 * 60_000;
/** A node that sends nothing for two heartbeats is gone, even when its connection never closed (sleep, lost Wi-Fi). */
const SILENT_MS = 2 * HEARTBEAT_MS;
const LAST_SEEN_WRITE_MS = 5 * 60_000;
/** At most one router-input write (inflight and moving averages) per node this often. */
const PERF_WRITE_MS = 2_000;
/** Weight of a new sample in the moving averages. */
const EWMA = 0.2;
/** Prefill samples need this many uncached prompt tokens, or fixed overhead dominates the rate. */
const MIN_PREFILL_SAMPLE = 128;
/** Decode samples need this many output tokens. */
const MIN_DECODE_SAMPLE = 8;
/** Longest a fan-out follower waits for its leader's prefill on this node before going ahead anyway. */
const FANOUT_WAIT_MS = 4_000;
/** Longest a node may take to co-sign, and how many may wait at once. */
const COSIGN_TIMEOUT_MS = 10_000;
const MAX_COSIGNS = 4;
/** Sockets on one node key that have connected but not said hello yet. */
const MAX_AWAITING_HELLO = 8;

export interface Attachment {
  phase: "await-hello" | "ready" | "gone";
  connectedAt: number;
  /** When the node's last ping arrived. */
  heardAt?: number;
  /** The provider's newest transaction when its registration was last read, and when that was checked. */
  chainTx?: string;
  chainAt?: number;
  expectSigner: string;
  provider?: string;
  signer?: string;
  status?: ProviderStatus;
  name?: string;
  operator?: "cusp" | "independent";
  node?: HelloFrame["node"];
  sessionId?: string;
}

/** The node behind this object: a dialled-in WebSocket, or the built-in Workers AI house node. */
interface Link {
  provider: string;
  signer: string;
  node: NodeInfo;
  send: (f: GatewayToNodeFrame) => void;
}

/** The model a request names: catalogue models have aliases, community models only their own id. */
const serves = (model: string) => (m: NodeModel) => (findModel(m.id)?.id ?? m.id) === model;

export interface ServeInput {
  requestId: string;
  account: string;
  keyHash: string | null;
  model: string;
  hashed: HashedRequest;
  forward: Record<string, unknown>;
  clientStream: boolean;
  offer: { priceIn: string; priceOut: string; priceCached: string; version: number };
  /** The buyer's hold on its ledger (gateway billing). Absent with `billing: "external"`. */
  hold?: Hold;
  /** The AccountLedger object holding the hold, when not named by `account` (session channels: `chan:<channel>`). */
  ledgerName?: string;
  /** The hold is on the agent's own channel and draws on an allowance kept in its owner's ledger (docs/agent-wallets.md). */
  allowance?: { account: string; key: string };
  /**
   * "external": the payment front door (x402 / MPP) holds and captures the buyer's money itself; this object only
   * checks the receipt, prices it (at most `ceilingMicro`), credits the provider and records the request.
   */
  billing?: "external";
  ceilingMicro?: string;
  /** The provider is on probation and this request reserved part of its daily cap (verifier/probation-cap.ts). */
  probation?: boolean;
  /** CUSP's own check, or a keep-warm request: left out of the public speed figures (src/traffic.ts). */
  traffic?: Traffic;
  created: number;
  deadlineMs: number;
  /** When the Worker accepted the request, ms: queue and TTFT are measured from here. */
  acceptedAt?: number;
  /** What the Worker's time went on before this object was asked, and when it asked (src/spans.ts). */
  spans?: Span[];
  sentAt?: number;
  /**
   * Prefix routing: `keys` are the prompt's prefix hashes of at least FANOUT_MIN_BLOCKS, deepest first (the fan-out
   * gate below); `blocks` is the prefix-index depth this node matched (requests.prefix_blocks).
   */
  prefix?: { keys: string[]; blocks: number };
  /** Set on the second leg of a hedged request. */
  hedge?: boolean;
  /** Another node can still take this request: give up on this one, retryably, after this long with no first frame. */
  firstFrameMs?: number;
  /** The model id the buyer asked for (`cusp/auto` included); `model` is the one that answers. */
  requestedModel?: string;
  /** Why `model` is not the one asked for; null when it is, or when the buyer left the choice to `cusp/auto`. */
  fallbackReason?: string | null;
}

/** The gateway's own timing for one request, independent of what the node signs (docs/spec.md section 10). */
export interface GatewayTiming {
  /** Accepted by the Worker to sent to the node. */
  queueMs: number;
  /** Accepted to the first output token relayed. */
  ttftMs: number | null;
  /** Accepted to the last frame. */
  totalMs: number;
  /** Mean per-token gap between the first and last output token. */
  gapMeanMs: number | null;
  /** p95 of the gaps between output frames: the stalls a reader sees. */
  stallP95Ms: number | null;
}

interface Pending {
  input: ServeInput;
  assembler: StreamAssembler;
  startedAt: number;
  /** Resolves once the first frame (chunks, done or error) arrives, so the Worker can still fail over before any byte. */
  first: { resolve: (f: "chunks" | "done" | "error") => void; promise: Promise<"chunks" | "done" | "error"> };
  writer: WritableStreamDefaultWriter<Uint8Array> | null;
  /** Chunk bytes received from the node so far (relayLimit). */
  relayed: number;
  usageChunk: Record<string, unknown> | null;
  finished: Promise<FinishResult>;
  finish: (r: FinishResult) => void;
  timer: ReturnType<typeof setTimeout>;
  error: ErrorFrame | null;
  /** Set once finalize has written the last frame; the stream closes as soon as a writer exists. */
  ended: boolean;
  /** Gateway measurements. */
  dispatchedAt: number;
  utilAtStart: number;
  firstTokenAt: number | null;
  lastTokenAt: number | null;
  frameGaps: number[];
}

export interface FinishResult {
  ok: boolean;
  meta: CuspMeta | null;
  error: ErrorFrame | null;
}

export interface CuspMeta {
  requestId: string;
  provider: string;
  model: string;
  manifestRoot: string;
  tier: string;
  costMicro: string;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
  /** The gateway's clock for this request, signed with its key and naming the receipt (`cusp.timing.v1`). */
  timingStatement?: TimingStatement | null;
  checks: { name: string; ok: boolean; detail?: string }[];
  timing?: GatewayTiming;
  /** The model id the buyer asked for. `model`, and the receipt, name the one that answered. */
  requested_model: string;
  fallback_reason: string | null;
}

function p95(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!;
}

/** The latest requests an endpoint's median starts from when its object restarts, and how old they may be. */
const SEED_SAMPLES = 50;
const SEED_WINDOW_MS = 7 * 86_400_000;

const ewma = (prev: number | null, sample: number) => (prev === null ? sample : prev + EWMA * (sample - prev));

/** A chunk that carries output the reader sees (text, reasoning or a tool call), as opposed to role or usage chunks. */
function carriesTokens(chunk: Record<string, unknown>): boolean {
  const d = (chunk.choices as { delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: unknown } }[] | undefined)?.[0]?.delta;
  if (!d) return false;
  const text = (v: unknown) => typeof v === "string" && v.length > 0;
  return text(d.content) || text(d.reasoning_content) || text(d.reasoning) || Array.isArray(d.tool_calls);
}

const enc = new TextEncoder();
const sse = (obj: unknown) => enc.encode(`data: ${typeof obj === "string" ? obj : JSON.stringify(obj)}\n\n`);

function deferred<T>(): { resolve: (v: T) => void; promise: Promise<T> } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { resolve, promise };
}

type Registration = { status: ProviderStatus; name: string; operator: "cusp" | "independent"; offers: Record<string, { priceIn: string; priceOut: string; priceCached: string; version: number; manifestRoot?: string }> };

export class ProviderConnection extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  /** Recent first-token times and speeds per model: a node may serve a fast model and a slow one. */
  private stats = { by: new Map<string, { ttft: number[]; tps: number[]; seeded?: boolean }>(), lastFlush: 0 };
  /** Router inputs (routing/expected.ts): moving averages of the gateway's own measurements. */
  private perf = { prefillTps: null as number | null, gapMs: null as number | null, stallP95Ms: null as number | null, lastWrite: 0, timer: null as ReturnType<typeof setTimeout> | null };
  /** Fan-out gate: prefix hash to the first-token promise of a request still in prefill on this node. */
  private prefilling = new Map<string, Promise<void>>();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/connect") return this.acceptNode(request, url);
    if (url.searchParams.get("signer")) this.signerHint = url.searchParams.get("signer");
    if (url.pathname === "/serve" && request.method === "POST") return this.serve((await request.json()) as ServeInput);
    if (url.pathname === "/info") return Response.json(this.info());
    if (url.pathname === "/builtin") return this.publishBuiltin();
    if (url.pathname === "/voucher" && request.method === "POST") {
      // A leg-2 voucher signed outside a request (a payout channel opened or topped up by the payments cron), for this
      // provider's connected node. A node of another provider never gets it.
      const { provider, voucher } = (await request.json()) as { provider: string; voucher: VoucherFrame };
      const l = this.link();
      if (l && l.provider === provider && voucher?.t === "voucher") l.send(voucher);
      return Response.json({ sent: !!(l && l.provider === provider) });
    }
    if (url.pathname === "/refresh" && request.method === "POST") return Response.json({ status: await this.refreshRegistration() });
    if (url.pathname === "/cosign" && request.method === "POST") return this.relayCosign((await request.json()) as { provider: string; message: string });
    if (url.pathname === "/warm" && request.method === "POST") {
      const w = (await request.json()) as { model: string; until: number };
      const ws = this.socket();
      if (ws) this.send(ws, { t: "warm", model: w.model, until: w.until });
      return Response.json({ sent: !!ws });
    }
    return new Response("not found", { status: 404 });
  }

  private socket(): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.phase === "ready") return ws;
    }
    return null;
  }

  /** This object's name (the node's signer), passed by the Worker; needed for the built-in node, which has no socket. */
  private signerHint: string | null = null;
  private builtinAborts = new Map<string, AbortController>();

  private link(): Link | null {
    const ws = this.socket();
    const a = ws ? (ws.deserializeAttachment() as Attachment) : null;
    if (ws && a?.provider && a.signer && a.node) return { provider: a.provider, signer: a.signer, node: a.node, send: (f) => this.send(ws, f) };
    const b = this.signerHint ? builtinNode(this.env, this.signerHint) : null;
    if (b) return { provider: b.provider, signer: b.signer, node: b.node, send: (f) => this.builtinSend(b, f) };
    return null;
  }

  private info(): Record<string, unknown> {
    const l = this.link();
    const a = this.socket()?.deserializeAttachment() as Attachment | undefined;
    return { connected: !!l, builtin: !!l && !a, provider: l?.provider ?? null, signer: l?.signer ?? null, status: a?.status ?? (l ? this.houseRegistration(l.provider, l.signer)?.status ?? "unregistered" : null), inflight: this.pending.size, node: l?.node ?? null };
  }

  /**
   * The provider's registration changed on chain while this node stayed connected: take its status and offers from the
   * directory's copy, publish the endpoints again, and tell the node. Null when no node is connected here.
   */
  private async refreshRegistration(): Promise<ProviderStatus | null> {
    const ws = this.socket();
    const a = ws?.deserializeAttachment() as Attachment | undefined;
    if (!ws || !a?.provider || !a.signer || !a.node) return null;
    const reg = await this.registration(a.provider, a.signer);
    ws.serializeAttachment({ ...a, status: reg.status, name: reg.name, operator: reg.operator } satisfies Attachment);
    await this.publish({ provider: a.provider, signer: a.signer, node: a.node });
    if (reg.status !== a.status) this.send(ws, { t: "provider", status: reg.status });
    return reg.status;
  }

  private cosigns = new Map<string, (f: CosignedFrame) => void>();

  /** Ask the connected node to sign its registration with its receipt key. The node checks the message itself. */
  private async relayCosign(q: { provider: string; message: string }): Promise<Response> {
    const refuse = (status: number, code: string, message: string) => Response.json({ error: { message, type: "provider_error", code } }, { status });
    const ws = this.socket();
    const a = ws?.deserializeAttachment() as Attachment | undefined;
    if (!ws || a?.provider !== q.provider) return refuse(409, "node_offline", "this node is not connected for this provider");
    if (!a.node?.features?.includes("cosign")) return refuse(409, "node_too_old", "this node's version cannot sign from the dashboard");
    if (this.cosigns.size >= MAX_COSIGNS) return refuse(429, "node_busy", "the node is already being asked to sign");
    const id = crypto.randomUUID();
    const answer = deferred<CosignedFrame | null>();
    this.cosigns.set(id, answer.resolve);
    const timer = setTimeout(() => answer.resolve(null), COSIGN_TIMEOUT_MS);
    this.send(ws, { t: "cosign", id, message: q.message });
    const f = await answer.promise;
    clearTimeout(timer);
    this.cosigns.delete(id);
    if (!f) return refuse(504, "node_timeout", "the node did not answer in time");
    if (typeof f.signature !== "string" || !/^[0-9a-f]{128}$/.test(f.signature)) return refuse(422, "node_refused", `the node refused to sign: ${cleanText(f.error, 160) ?? "no reason given"}`);
    return Response.json({ signature: f.signature });
  }

  private async publishBuiltin(): Promise<Response> {
    const b = builtinNode(this.env, this.signerHint ?? undefined);
    if (!b) return Response.json({ published: false, reason: "Workers AI house node not configured" }, { status: 404 });
    await this.publish(b);
    return Response.json({ published: true, signer: b.signer, models: b.node.models.map((m) => m.id) });
  }

  private builtinSend(b: BuiltinNode, f: GatewayToNodeFrame): void {
    if (f.t === "req") void this.runBuiltin(b, f);
    else if (f.t === "cancel") this.builtinAborts.get(f.id)?.abort();
  }

  /** Serve one request through Workers AI, then sign a receipt for exactly what was streamed, as an outside node would. */
  private async runBuiltin(b: BuiltinNode, f: RequestFrame): Promise<void> {
    const m = WORKERS_AI_MODELS[String(f.body.model)];
    if (!m || !this.env.AI) return this.onError({ t: "error", id: f.id, status: 503, code: "model_not_served", message: "not served by the Workers AI house node", retryable: true });
    const budgetKey = `house-tokens:${new Date().toISOString().slice(0, 10)}`;
    const budget = Number(this.env.HOUSE_AI_DAILY_TOKENS ?? 300_000);
    const used = (await this.ctx.storage.get<number>(budgetKey)) ?? 0;
    if (used >= budget) return this.onError({ t: "error", id: f.id, status: 503, code: "house_budget", message: "the CUSP house node has used today's free allowance; it resets at 00:00 UTC", retryable: true });
    const ac = new AbortController();
    this.builtinAborts.set(f.id, ac);
    const started = Date.now();
    let ttft = 0;
    let lastAt: number | null = null;
    const asm = new StreamAssembler();
    const relay = (chunks: Record<string, unknown>[]) => {
      if (!chunks.length) return;
      for (const c of chunks) {
        if (!asm.push(c)) continue;
        const now = Date.now();
        if (!ttft) ttft = Math.max(1, now - started);
        lastAt = now;
      }
      this.onChunks(f.id, chunks.map((c) => JSON.stringify(c)));
    };
    try {
      const out = (await this.env.AI.run(m.upstream as never, upstreamBody(m, f.body) as never, { signal: ac.signal } as never)) as unknown;
      if (!(out instanceof ReadableStream)) throw new Error("Workers AI returned no stream");
      for await (const ev of sseEvents(out as ReadableStream<Uint8Array>)) {
        if (ac.signal.aborted) throw new Error("cancelled");
        relay(normalizeEvent(ev));
      }
      const maxTokens = Number(f.body.max_tokens ?? m.maxOutput);
      if (!asm.usage) {
        // The upstream reported no usage: count the visible tokens the same way the gateway estimates prompts (test tokens only).
        const text = (asm.assembled().content ?? "") + (asm.assembled().reasoning ?? "");
        const completion = Math.max(1, Math.ceil(text.length / 4));
        relay([{ choices: [], usage: { prompt_tokens: estimatePromptTokens(f.body.messages as never, (f.body.tools as never) ?? null), completion_tokens: completion, total_tokens: 0 } }]);
      }
      if (!asm.finishReason) relay([{ choices: [{ index: 0, delta: {}, finish_reason: (asm.usage?.completion_tokens ?? 0) >= maxTokens ? "length" : "stop" }] }]);
      const u = asm.usage ?? {};
      const body = f.body as Record<string, unknown>;
      const receipt: ReceiptV1 = {
        v: 1,
        requestId: f.id,
        provider: b.provider,
        signer: b.signer,
        model: String(body.model),
        manifestRoot: m.manifestRoot,
        quantization: m.quantization,
        kvCacheDtype: null,
        engine: "workers-ai",
        engineVersion: null,
        gpuClass: null,
        servedVia: "upstream",
        upstream: WORKERS_AI_UPSTREAM,
        sampling: { temperature: (body.temperature as number) ?? null, top_p: (body.top_p as number) ?? null, top_k: (body.top_k as number) ?? null, max_tokens: (body.max_tokens as number) ?? null, seed: (body.seed as number) ?? null },
        requestHash: requestHashV1(body as never),
        responseHash: responseHashV1(asm.assembled()),
        promptTokens: u.prompt_tokens ?? 0,
        completionTokens: u.completion_tokens ?? 0,
        cachedTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
        reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
        finishReason: asm.finishReason,
        ttftMs: ttft,
        latencyMs: Date.now() - started,
        // Signed like an outside node's: received, first and last token, by this Worker's clock.
        timing: { receivedAt: started, firstTokenAt: ttft ? started + ttft : null, lastTokenAt: ttft ? Math.max(lastAt ?? started + ttft, started + ttft) : null },
        servedAt: Date.now(),
        offerVersion: f.offerVersion,
        nonce: randomNonceHex(),
      };
      this.onDone({ t: "done", id: f.id, receipt: signReceiptV1(b.key, receipt) });
      await this.ctx.storage.put(budgetKey, ((await this.ctx.storage.get<number>(budgetKey)) ?? 0) + receipt.promptTokens + receipt.completionTokens);
    } catch (e) {
      this.onError({ t: "error", id: f.id, status: 502, code: ac.signal.aborted ? "cancelled" : "upstream_error", message: String((e as Error).message ?? e).slice(0, 300), retryable: asm.chunks === 0 });
    } finally {
      this.builtinAborts.delete(f.id);
    }
  }

  private acceptNode(request: Request, url: URL): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected a WebSocket upgrade", { status: 426 });
    const signer = url.searchParams.get("signer") ?? "";
    const waiting = this.ctx.getWebSockets().filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.phase === "await-hello").length;
    if (waiting >= MAX_AWAITING_HELLO) return new Response("too many connections waiting for a hello", { status: 429 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ phase: "await-hello", connectedAt: Date.now(), expectSigner: signer } satisfies Attachment);
    void this.ctx.storage.setAlarm(Date.now() + HELLO_TIMEOUT_MS);
    const headers: Record<string, string> = {};
    if ((request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim()).includes("cusp-node.v1")) headers["Sec-WebSocket-Protocol"] = "cusp-node.v1";
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  /** Closes connections that never said hello, and nodes that went silent. Runs while any connection is open. */
  async alarm(): Promise<void> {
    const now = Date.now();
    let next = Infinity;
    let ready = false;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a || a.phase === "gone") continue;
      if (a.phase === "ready") ready = true;
      const until = a.phase === "ready" ? (a.heardAt ?? a.connectedAt) + SILENT_MS : a.connectedAt + HELLO_TIMEOUT_MS;
      if (until > now) next = Math.min(next, until);
      else if (a.phase === "ready") {
        ws.close(4009, "heartbeat timeout");
        await this.nodeLeft(ws, a);
      } else ws.close(4001, "hello timeout");
    }
    // A gateway restart drops the socket without a close event; a node that did not come back is offline.
    const signer = ready ? undefined : await this.ctx.storage.get<string>("signer");
    if (signer) await this.markOffline(signer);
    if (next !== Infinity) await this.ctx.storage.setAlarm(next);
  }

  private async markOffline(signer: string): Promise<void> {
    await this.ctx.storage.delete("signer");
    await this.env.DB.prepare("UPDATE endpoints SET connected = 0, inflight = 0, last_seen = ? WHERE signer = ?").bind(Date.now(), signer).run();
  }

  private send(ws: WebSocket, f: GatewayToNodeFrame): void {
    ws.send(JSON.stringify(f));
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment;
    const f = parseFrame<NodeToGatewayFrame>(message);
    if (a.phase === "gone") return;
    if (!f) return ws.close(4002, "bad frame");
    if (a.phase === "await-hello") {
      if (f.t !== "hello") return ws.close(4002, "hello first");
      return this.onHello(ws, a, f);
    }
    switch (f.t) {
      case "chunks":
        return this.onChunks(f.id, f.data);
      case "done":
        return this.onDone(f);
      case "error":
        return this.onError(f);
      case "cosigned":
        this.cosigns.get(f.id)?.(f);
        return;
      case "ping":
        this.send(ws, { t: "pong", ts: Date.now() });
        ws.serializeAttachment({ ...a, heardAt: Date.now() } satisfies Attachment);
        await this.heartbeat(a);
        return this.watchChain(ws);
      case "status":
        if (f.stats && Number.isFinite(f.stats.waiting) && Number.isFinite(f.stats.running)) {
          // The engine's queue and KV use feed routing (expected queue time; a nearly full KV cache counts as busy).
          const kv = typeof f.stats.kvUsage === "number" && Number.isFinite(f.stats.kvUsage) ? Math.min(1, Math.max(0, f.stats.kvUsage)) : null;
          this.engineStats = { waiting: Math.max(0, Math.floor(f.stats.waiting)), kvUsage: kv };
          this.schedulePerfWrite();
        }
        if (f.models) {
          const node = { ...cleanNodeInfo({ ...a.node!, models: f.models, capacity: f.capacity }), load: cleanLoad(f.load) };
          ws.serializeAttachment({ ...a, node });
          if (a.provider && a.signer) await this.publish({ provider: a.provider, signer: a.signer, node });
        }
        return;
      default:
        return;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (a?.phase === "ready") await this.nodeLeft(ws, a);
  }

  /** This connection is over: fail what it was serving and list the node as offline, unless a newer one took over. */
  private async nodeLeft(ws: WebSocket, a: Attachment): Promise<void> {
    ws.serializeAttachment({ ...a, phase: "gone" } satisfies Attachment);
    const live = this.ctx.getWebSockets().some((o) => o !== ws && (o.deserializeAttachment() as Attachment | null)?.phase === "ready");
    if (live) return;
    for (const id of [...this.pending.keys()]) {
      this.onError({ t: "error", id, status: 502, code: "node_disconnected", message: "the provider node disconnected", retryable: true });
    }
    if (a.signer) await this.markOffline(a.signer);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private async onHello(ws: WebSocket, a: Attachment, h: HelloFrame): Promise<void> {
    const check = verifyHello(h);
    if (check.ok && !isPubkey(h.provider)) return ws.close(4003, "hello malformed");
    if (!check.ok) return ws.close(4003, `hello ${check.reason}`);
    if (a.expectSigner && a.expectSigner !== h.signer) return ws.close(4003, "hello signer does not match the connect URL");
    const now = Date.now();
    // In storage, not memory: the object hibernates between frames and would forget them.
    if (!(await useNonceIn(doStorage(this.ctx.storage), "hello:", h.nonce, now, NONCE_TTL_MS))) return ws.close(4003, "hello replayed");
    const node = cleanNodeInfo(h.node);

    const reg = await this.registration(h.provider, h.signer, true);
    // One live connection per node key: a new hello replaces the old socket.
    for (const other of this.ctx.getWebSockets()) if (other !== ws) other.close(4000, "replaced by a newer connection");
    const sessionId = crypto.randomUUID();
    const next: Attachment = { ...a, phase: "ready", heardAt: now, provider: h.provider, signer: h.signer, status: reg.status, name: reg.name, operator: reg.operator, node, sessionId };
    ws.serializeAttachment(next);
    await this.ctx.storage.put("signer", h.signer);
    // `gateway` is the key the node accepts leg-2 vouchers from: ROUTER_KEY when it is set apart from GATEWAY_KEY.
    const gateway = publicKeyOf(hexSeed(this.env.ROUTER_KEY ?? this.env.GATEWAY_KEY));
    this.send(ws, { t: "welcome", sessionId, status: reg.status, heartbeatMs: HEARTBEAT_MS, gateway, countersigner: publicKeyOf(hexSeed(this.env.GATEWAY_KEY)) });
    await this.publish({ provider: h.provider, signer: h.signer, node });
  }

  /** Who this node is, until the program's Provider and ReceiptKey accounts are synced: house providers from config, everyone else unregistered. */
  private houseRegistration(provider: string, signer: string): Registration | null {
    const house = houseProviders(this.env).find((p) => p.provider === provider && p.signers.includes(signer));
    return house ? { status: house.status, name: house.name, operator: house.operator, offers: house.offers } : null;
  }

  /**
   * Who this node is: a house provider (HOUSE_PROVIDERS), else a provider registered on chain whose receipt keys include
   * this signer (D1 `chain_providers`, synced from the program; at hello an unknown provider is looked up on chain
   * first, so a node can start right after `cusp-node register`), else unregistered.
   */
  private async registration(provider: string, signer: string, lookup = false): Promise<Registration> {
    const house = this.houseRegistration(provider, signer);
    if (house) return house;
    let chain = await chainProvider(this.env.DB, provider);
    if (lookup && !chain?.signers.includes(signer)) {
      const synced = await syncRegistry(this.env as Env & { SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string }, provider).catch((e: unknown) => (console.log(`chain lookup ${provider}: ${String(e)}`), null));
      if (synced) chain = await chainProvider(this.env.DB, provider);
    }
    if (chain?.signers.includes(signer)) return { status: gatewayStatus(chain.status), name: chain.name || `provider ${provider.slice(0, 6)}`, operator: "independent", offers: chain.offers };
    return { status: "unregistered", name: `node ${signer.slice(0, 6)}`, operator: "independent", offers: {} };
  }

  /**
   * Write this node's models to the directory: routable when the engine is ready, the manifest is accepted and an offer
   * exists. The list replaces the last one, so a model the node withdrew stops being routed. Models still loading are
   * listed as such, for the capacity plan and the 503's Retry-After, and are never routable.
   */
  private async publish(a: { provider: string; signer: string; node: NodeInfo }): Promise<void> {
    const reg = await this.registration(a.provider, a.signer);
    const house = !!this.houseRegistration(a.provider, a.signer);
    const now = Date.now();
    const load: NodeLoad | undefined = a.node.load;
    const phase = load?.phase ?? "ready";
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
    const stmts: D1PreparedStatement[] = [
      // Every row of this key follows the node, also when it moved to another provider (cusp-node login). A row keeps its
      // faults and score but never the standing or the tier it had under the old provider, which would vouch for this key here.
      this.env.DB.prepare("UPDATE endpoints SET connected = 0, routable = 0, provider = ?2, name = ?3, operator = ?4, status = ?5, tier = CASE WHEN provider = ?2 THEN tier ELSE 'signed' END WHERE signer = ?1").bind(a.signer, a.provider, reg.name, reg.operator, reg.status),
    ];
    const listed: NodeModel[] = phase === "loading" && Array.isArray(load?.pending) ? load.pending : a.node.models;
    for (const m of listed) {
      const cat = findModel(m.id);
      const manifest = cat ? acceptedManifest(cat, m.manifestRoot) : undefined;
      // A name is taken only for a node whose receipt key its provider's wallet registered.
      const refused = cat || !m.community ? null : reg.status === "unregistered" || house ? publishProblem(m) : await claim(this.env.DB, a.provider, m, now);
      const community = !cat && !!m.community && !refused;
      // A chain offer prices one manifest; a house offer covers the model.
      const offer = cat || community ? offerFor(reg.offers, cat?.id ?? m.id, m.manifestRoot) : undefined;
      let reason: string | null = null;
      if (!cat && !community) reason = refused ?? "model not in the catalogue";
      else if (cat && !manifest) reason = "manifest root not accepted for this model";
      else if (!offer) reason = reg.status === "unregistered" ? "provider not registered on chain" : "no offer for this model";
      if (reason === null && phase !== "ready") reason = phase === "loading" ? "the engine is loading the model" : "the node is draining";
      const routable = reason === null && (reg.status === "active" || reg.status === "probation") ? 1 : 0;
      stmts.push(
        this.env.DB.prepare(
          `INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, supports, price_in, price_out, price_cached, offer_version, status, routable, reason, capacity, inflight, connected, last_seen, engine, gpu_class, phase, phase_since, cold_start_ms, community)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 0, 1, ?19, ?20, ?21, ?22, ?23, ?24, ?25)
           ON CONFLICT (signer, model) DO UPDATE SET tier = CASE WHEN manifest_root = ?6 THEN tier ELSE 'signed' END, provider = ?3, name = ?4, operator = ?5, manifest_root = ?6, quantization = ?7, context_length = ?8, max_output = ?9, supports = ?10,
             price_in = ?11, price_out = ?12, price_cached = ?13, offer_version = ?14, status = ?15, routable = ?16, reason = ?17, capacity = ?18, connected = 1, last_seen = ?19, engine = ?20, gpu_class = ?21, phase = ?22, phase_since = ?23, cold_start_ms = COALESCE(?24, cold_start_ms), community = ?25`,
        ).bind(
          a.signer,
          cat?.id ?? m.id,
          a.provider,
          reg.name,
          reg.operator,
          m.manifestRoot,
          manifest?.quantization ?? m.quantization,
          Math.min(m.contextLength, cat?.contextLength ?? m.contextLength),
          Math.min(m.maxOutput, cat?.maxOutput ?? m.maxOutput),
          JSON.stringify(m.supports),
          offer?.priceIn ?? null,
          offer?.priceOut ?? null,
          offer?.priceCached ?? null,
          offer?.version ?? null,
          reg.status,
          routable,
          reason,
          Math.max(1, a.node.capacity),
          now,
          a.node.engine,
          a.node.gpuClass,
          phase,
          num(load?.since),
          num(load?.coldStartMs),
          community ? 1 : 0,
        ),
      );
    }
    if (stmts.length) await this.env.DB.batch(stmts);
  }

  private async serve(input: ServeInput): Promise<Response> {
    // The step from the Worker to this object, as the two clocks have it.
    if (input.spans && input.sentAt && input.acceptedAt) input.spans.push(["relay", input.sentAt - input.acceptedAt, Math.max(0, Date.now() - input.sentAt)]);
    const l = this.link();
    const retry = (status: number, code: string, message: string) =>
      new Response(JSON.stringify({ error: { message, type: "provider_error", code } }), { status, headers: { "content-type": "application/json", "x-cusp-retryable": "1" } });
    if (!l) return retry(503, "node_offline", "the provider node is not connected");
    if (l.node.load && l.node.load.phase !== "ready") return retry(503, "node_loading", `the provider node is ${l.node.load.phase}`);
    if (this.pending.size >= Math.max(1, l.node.capacity)) return retry(503, "node_busy", "the provider node is at capacity");
    const nodeModel = l.node.models.find(serves(input.model));
    if (!nodeModel) return retry(503, "model_gone", "the provider node no longer serves this model");

    // Fan-out gate: a request sharing a long prefix with one still in prefill here waits for that leader's first token,
    // so it reuses the warm prefix cache instead of computing the same prefix in parallel (bounded by FANOUT_WAIT_MS).
    const gateKeys = input.prefix?.keys ?? [];
    const leader = gateKeys.map((k) => this.prefilling.get(k)).find((x) => x !== undefined);
    if (leader) {
      await Promise.race([leader, new Promise((r) => setTimeout(r, FANOUT_WAIT_MS))]);
      if (!this.link()) return retry(503, "node_offline", "the provider node is not connected");
      if (this.pending.size >= Math.max(1, l.node.capacity)) return retry(503, "node_busy", "the provider node is at capacity");
    }

    const first = deferred<"chunks" | "done" | "error">();
    const firstToken = first.promise.then(() => undefined);
    for (const k of gateKeys) {
      if (this.prefilling.has(k)) continue;
      this.prefilling.set(k, firstToken);
      void firstToken.then(() => {
        if (this.prefilling.get(k) === firstToken) this.prefilling.delete(k);
      });
    }
    const fin = deferred<FinishResult>();
    const p: Pending = {
      input,
      assembler: new StreamAssembler(),
      startedAt: Date.now(),
      first,
      writer: null,
      relayed: 0,
      usageChunk: null,
      finished: fin.promise,
      finish: fin.resolve,
      error: null,
      ended: false,
      dispatchedAt: Date.now(),
      utilAtStart: Math.min(1, this.pending.size / Math.max(1, l.node.capacity)),
      firstTokenAt: null,
      lastTokenAt: null,
      frameGaps: [],
      timer: setTimeout(() => this.onError({ t: "error", id: input.requestId, status: 504, code: "deadline", message: "the provider did not finish in time", retryable: false }), input.deadlineMs),
    };
    this.pending.set(input.requestId, p);
    this.schedulePerfWrite();
    l.send({ t: "req", id: input.requestId, body: { ...input.forward, model: nodeModel.id }, deadlineMs: input.deadlineMs, offerVersion: input.offer.version });

    const slow = input.firstFrameMs
      ? setTimeout(() => {
          if (p.assembler.chunks > 0 || !this.pending.has(input.requestId)) return;
          l.send({ t: "cancel", id: input.requestId });
          this.onError({ t: "error", id: input.requestId, status: 504, code: "first_token_timeout", message: "the provider did not start answering in time", retryable: true });
        }, input.firstFrameMs)
      : undefined;
    const firstKind = await first.promise;
    clearTimeout(slow);
    if (firstKind === "error" && p.assembler.chunks === 0) {
      const e = p.error!;
      return new Response(JSON.stringify({ error: { message: e.message, type: "provider_error", code: e.code } }), { status: e.status, headers: { "content-type": "application/json", ...(e.retryable ? { "x-cusp-retryable": "1" } : {}) } });
    }

    if (!input.clientStream) {
      const r = await p.finished;
      if (!r.meta) return Response.json({ error: { message: "the gateway could not finish this request", type: "server_error", code: "internal" } }, { status: 500 });
      const id = `chatcmpl-${input.requestId}`;
      const body = { ...p.assembler.completion(id, input.model, input.created), cusp: r.meta };
      return Response.json(body, { headers: { ...this.metaHeaders(r.meta), ...this.timingHeader(p) } });
    }

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    // Queue what arrived while we waited for the first frame, synchronously, so order is kept; writes queue in order.
    for (const b of this.buffered.get(input.requestId) ?? []) writer.write(b).catch(() => this.clientGone(p));
    this.buffered.delete(input.requestId);
    p.writer = writer;
    if (p.ended) writer.close().catch(() => undefined);
    return new Response(readable, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", ...this.metaHeaders(null, input), ...this.timingHeader(p) } });
  }

  private timingHeader(p: Pending): Record<string, string> {
    return p.input.spans ? { "server-timing": serverTiming(p.input.spans, Math.max(0, p.dispatchedAt - (p.input.acceptedAt ?? p.startedAt))) } : {};
  }

  private metaHeaders(meta: CuspMeta | null, input?: ServeInput): Record<string, string> {
    const h: Record<string, string> = { "cusp-request-id": meta?.requestId ?? input?.requestId ?? "", "cusp-provider": this.link()?.provider ?? "", "cusp-model": meta?.model ?? input?.model ?? "" };
    if (meta) {
      h["cusp-manifest-root"] = meta.manifestRoot;
      h["cusp-tier"] = meta.tier;
      h["cusp-cost-micro"] = meta.costMicro;
    }
    const requested = meta?.requested_model ?? input?.requestedModel;
    if (requested) h["cusp-requested-model"] = requested;
    const why = meta ? meta.fallback_reason : input?.fallbackReason;
    if (why) h["cusp-fallback-reason"] = why;
    return h;
  }

  private buffered = new Map<string, Uint8Array[]>();

  private emit(p: Pending, bytes: Uint8Array): void {
    if (!p.input.clientStream) return;
    if (!p.writer) {
      const q = this.buffered.get(p.input.requestId) ?? [];
      q.push(bytes);
      this.buffered.set(p.input.requestId, q);
      return;
    }
    p.writer.write(bytes).catch(() => this.clientGone(p));
  }

  private clientGone(p: Pending): void {
    const l = this.link();
    if (l && this.pending.has(p.input.requestId)) l.send({ t: "cancel", id: p.input.requestId });
  }

  private onChunks(id: string, data: string[]): void {
    const p = this.pending.get(id);
    if (!p || !Array.isArray(data)) return;
    let tokens = false;
    const as = { id: `chatcmpl-${id}`, model: p.input.model, created: p.input.created };
    for (const raw of data) {
      if (typeof raw !== "string") continue;
      p.relayed += raw.length;
      if (p.relayed > relayLimit(p.input.hashed.max_tokens)) {
        this.link()?.send({ t: "cancel", id });
        return this.onError({ t: "error", id, status: 502, code: "output_too_large", message: "the provider node sent far more than max_tokens allows", retryable: false });
      }
      let chunk: unknown;
      try {
        chunk = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isChunk(chunk)) continue;
      p.assembler.push(chunk);
      if (!tokens && carriesTokens(chunk)) tokens = true;
      const choices = chunk.choices as unknown[] | null | undefined;
      if (chunk.usage && (!choices || choices.length === 0)) {
        p.usageChunk = { ...buyerChunk(chunk, as), usage: buyerUsage(chunk.usage) };
        continue;
      }
      this.emit(p, sse(buyerChunk(chunk, as)));
    }
    if (tokens) {
      const now = Date.now();
      if (p.firstTokenAt === null) p.firstTokenAt = now;
      else if (p.lastTokenAt !== null && p.frameGaps.length < 8192) p.frameGaps.push(now - p.lastTokenAt);
      p.lastTokenAt = now;
    }
    p.first.resolve("chunks");
  }

  private onError(raw: ErrorFrame): void {
    const p = this.pending.get(raw.id);
    if (!p) return;
    const f = cleanError(raw);
    p.error = f;
    p.first.resolve("error");
    void this.finalize(p, null, f);
  }

  private onDone(f: DoneFrame): void {
    const p = this.pending.get(f.id);
    if (!p) return;
    p.first.resolve("done");
    void this.finalize(p, f.receipt, null);
  }

  /** Settle the request. Whatever goes wrong inside, the buyer's hold is released and the answer ends. */
  private async finalize(p: Pending, receipt: SignedReceiptV1 | null, error: ErrorFrame | null): Promise<void> {
    if (!this.pending.has(p.input.requestId)) return;
    this.pending.delete(p.input.requestId);
    clearTimeout(p.timer);
    // A full node just freed a slot: tell the router now, not at the next throttled write, or the next request
    // would read it as still full.
    if (this.pending.size + 1 >= Math.max(1, this.link()?.node.capacity ?? 1)) this.schedulePerfWrite(true);
    try {
      await this.settle(p, receipt, error);
    } catch (e) {
      console.error("finalize", p.input.requestId, String(e));
      // A no-op when the capture went through before the failure.
      if (p.input.hold) await this.env.LEDGER.get(this.env.LEDGER.idFromName(p.input.ledgerName ?? p.input.account)).release(p.input.hold).catch(() => undefined);
      if (p.input.clientStream && !p.ended) {
        this.emit(p, sse({ error: { message: "the gateway could not finish this request", type: "server_error", code: "internal" } }));
        this.emit(p, sse("[DONE]"));
        p.ended = true;
        if (p.writer) await p.writer.close().catch(() => undefined);
      }
      p.finish({ ok: false, meta: null, error: { t: "error", id: p.input.requestId, status: 500, code: "internal", message: "the gateway could not finish this request", retryable: false } });
    }
  }

  /** Check the receipt against what was relayed, bill, countersign, record, then close the stream. */
  private async settle(p: Pending, receipt: SignedReceiptV1 | null, error: ErrorFrame | null): Promise<void> {
    const a = this.link();
    const input = p.input;
    const ledger = this.env.LEDGER.get(this.env.LEDGER.idFromName(input.ledgerName ?? input.account));
    /** One that fails stays counted at the most the request could cost. */
    const settleAllowance = async (micro: string) => {
      const a = input.allowance;
      if (a) await this.env.LEDGER.get(this.env.LEDGER.idFromName(a.account)).settleAllowance(a.account, a.key, input.requestId, micro).catch((e) => console.error("allowance", input.requestId, String(e)));
    };
    const release = async () => {
      if (input.hold) await ledger.release(input.hold);
      await settleAllowance("0");
    };
    const nodeModel = a?.node.models.find(serves(input.model));
    const usage = p.assembler.usage;

    let checks: CuspMeta["checks"] = [];
    let billed = 0n;
    let providerShare = 0n;
    let countersig: Countersignature | null = null;
    let status = "error";
    if (receipt && !error) {
      const v = verifyReceiptV1(receipt, {
        registeredSigners: a?.signer ? [a.signer] : [],
        provider: a?.provider,
        requestId: input.requestId,
        model: input.model,
        manifestRoot: nodeModel?.manifestRoot,
        requestHash: requestHashV1(input.hashed),
        response: p.assembler.assembled(),
      });
      checks = v.checks;
      const r = receipt.receipt;
      const plausible = plausibleUsage(r);
      checks.push({ name: "usage is plausible", ok: plausible });
      const usageMatches = !usage || ((usage.prompt_tokens ?? r.promptTokens) === r.promptTokens && (usage.completion_tokens ?? r.completionTokens) === r.completionTokens);
      checks.push({ name: "usage matches stream", ok: usageMatches });
      checks.push({ name: "offer version", ok: r.offerVersion === input.offer.version, detail: String(r.offerVersion) });
      const ok = checks.every((c) => c.ok);
      if (ok && !p.assembler.empty()) {
        const price: OfferPrice = { priceIn: BigInt(input.offer.priceIn), priceOut: BigInt(input.offer.priceOut), priceCached: BigInt(input.offer.priceCached) };
        const u = { promptTokens: r.promptTokens, completionTokens: r.completionTokens, cachedTokens: r.cachedTokens };
        const cost = buyerCost(u, price, feesOf(this.env));
        let cap: { billedMicro: string; channel?: string | null; cumulativeMicro: string | null };
        if (input.billing === "external" || !input.hold) {
          const ceiling = BigInt(input.ceilingMicro ?? cost.total.toString());
          cap = { billedMicro: (cost.total < ceiling ? cost.total : ceiling).toString(), channel: null, cumulativeMicro: null };
        } else {
          cap = await ledger.capture(input.hold, cost.total.toString());
          await settleAllowance(cap.billedMicro);
        }
        billed = BigInt(cap.billedMicro);
        providerShare = payableShare(cost.provider, cost.total, billed);
        countersig = countersign(hexSeed(this.env.GATEWAY_KEY), { requestId: input.requestId, receiptHash: receiptV1Hash(r), billedMicro: cap.billedMicro, payer: input.account, channel: cap.channel ?? null, cumulativeMicro: cap.cumulativeMicro });
        status = "ok";
        // A keep-warm request is a few tokens long: its times say nothing about a real one's.
        if (input.traffic !== "warm") {
          this.recordStats(input.model, r.ttftMs, r.completionTokens, r.latencyMs - r.ttftMs);
          this.learn(p, r);
        }
        if (a) this.ctx.waitUntil(this.leg2(a.provider, "credit", input.requestId, providerShare));
      } else {
        await release();
        status = ok ? "empty" : "receipt_fault";
        if (!ok && a && plausible) {
          const price: OfferPrice = { priceIn: BigInt(input.offer.priceIn), priceOut: BigInt(input.offer.priceOut), priceCached: BigInt(input.offer.priceCached) };
          const claimed = providerCost({ promptTokens: r.promptTokens, completionTokens: r.completionTokens, cachedTokens: r.cachedTokens }, price);
          this.ctx.waitUntil(this.leg2(a.provider, "withhold", input.requestId, claimed, checks.filter((c) => !c.ok).map((c) => c.name).join(", ")));
        }
      }
    } else if (!(error?.retryable && p.assembler.chunks === 0)) {
      // A failure the Worker may retry on another node keeps the hold: it pays for that node's answer.
      await release();
    }

    if (input.probation && a) this.ctx.waitUntil(this.settleProbation(a.provider, a.signer, input, billed));

    const end = Date.now();
    const acceptedAt = input.acceptedAt ?? p.startedAt;
    const completion = receipt?.receipt.completionTokens ?? usage?.completion_tokens ?? 0;
    const timing: GatewayTiming = {
      queueMs: Math.max(0, p.dispatchedAt - acceptedAt),
      ttftMs: p.firstTokenAt === null ? null : p.firstTokenAt - acceptedAt,
      totalMs: end - acceptedAt,
      gapMeanMs: p.firstTokenAt !== null && p.lastTokenAt !== null && completion > 1 ? Math.round(((p.lastTokenAt - p.firstTokenAt) / (completion - 1)) * 100) / 100 : null,
      stallP95Ms: p95(p.frameGaps),
    };
    // The gateway's own clock, signed and tied to the receipt it timed, so a buyer can hold the provider's signed
    // times against it (sdk/src/receipt-verify.ts). Only an answer with a receipt has something to tie it to.
    let timingStatement: TimingStatement | null = null;
    if (receipt) {
      try {
        timingStatement = signTimingStatement(hexSeed(this.env.GATEWAY_KEY), {
          requestId: input.requestId,
          receiptHash: receiptV1Hash(receipt.receipt),
          requestHash: receipt.receipt.requestHash,
          provider: receipt.receipt.provider,
          acceptedAt,
          dispatchedAt: p.dispatchedAt,
          firstTokenAt: p.firstTokenAt,
          lastTokenAt: p.lastTokenAt,
          doneAt: end,
        });
      } catch (e) {
        console.error("timing statement", input.requestId, String(e));
      }
    }
    const meta: CuspMeta = {
      requestId: input.requestId,
      provider: a?.provider ?? "",
      model: input.model,
      manifestRoot: nodeModel?.manifestRoot ?? "",
      tier: status === "ok" ? "signed" : "none",
      costMicro: billed.toString(),
      receipt,
      countersignature: countersig,
      timingStatement,
      checks,
      timing,
      requested_model: input.requestedModel ?? input.model,
      fallback_reason: input.fallbackReason ?? null,
    };

    if (input.clientStream) {
      if (error && p.assembler.chunks > 0) this.emit(p, sse({ error: { message: error.message, type: "provider_error", code: error.code } }));
      const usageChunk = p.usageChunk ?? { id: `chatcmpl-${input.requestId}`, object: "chat.completion.chunk", created: input.created, model: input.model, choices: [] };
      if (receipt && !usageChunk.usage) {
        usageChunk.usage = { prompt_tokens: receipt.receipt.promptTokens, completion_tokens: receipt.receipt.completionTokens, total_tokens: receipt.receipt.promptTokens + receipt.receipt.completionTokens };
      }
      this.emit(p, sse({ ...usageChunk, cusp: meta }));
      this.emit(p, sse("[DONE]"));
      p.ended = true;
      if (p.writer) await p.writer.close().catch(() => undefined);
    }
    p.finish({ ok: status === "ok", meta, error });

    const r = receipt?.receipt;
    const h = input.hashed;
    // What the verifier's feed recounts and scores (verifier/src/api/contract.ts FeedRecord), kept 7 days.
    const feedRequest = { messages: h.messages, tools: h.tools ?? null, tool_choice: h.tool_choice ?? null, response_format: h.response_format ?? null, max_tokens: h.max_tokens ?? null, temperature: h.temperature ?? null, top_p: h.top_p ?? null, top_k: h.top_k ?? null, seed: h.seed ?? null, stop: h.stop ?? null };
    const answer = p.assembler.chunks > 0 ? p.assembler.assembled() : null;
    const feedResponse = answer ? { content: answer.content, reasoning: answer.reasoning ?? null, tool_calls: answer.tool_calls ?? null, finish_reason: answer.finish_reason } : null;
    const db = this.env.DB;
    const logged = [
      db.prepare(
        `INSERT OR REPLACE INTO requests (id, account, key_hash, provider, signer, model, status, billed_micro, provider_micro, prompt_tokens, completion_tokens, cached_tokens, ttft_ms, latency_ms, receipt_hash, tier, receipt, countersig, error, created_at,
           queue_ms, gw_ttft_ms, gw_total_ms, gap_mean_ms, stall_p95_ms, prefix_blocks, hedged, manifest_root, offer, error_status, below_capacity, traffic)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${TRAFFIC_SQL})`,
      )
        .bind(
          input.requestId,
          input.account,
          input.keyHash,
          a?.provider ?? null,
          a?.signer ?? null,
          input.model,
          status,
          billed.toString(),
          status === "ok" ? providerShare.toString() : "0",
          r?.promptTokens ?? null,
          r?.completionTokens ?? null,
          r?.cachedTokens ?? null,
          r?.ttftMs ?? null,
          r?.latencyMs ?? Date.now() - p.startedAt,
          r ? receiptV1Hash(r) : null,
          meta.tier,
          receipt ? JSON.stringify(receipt) : null,
          countersig ? JSON.stringify(countersig) : null,
          error ? `${error.code}: ${error.message}` : status === "receipt_fault" ? JSON.stringify(checks.filter((c) => !c.ok)) : null,
          input.created * 1000,
          timing.queueMs,
          timing.ttftMs,
          timing.totalMs,
          timing.gapMeanMs,
          timing.stallP95Ms,
          input.prefix?.blocks ?? null,
          input.hedge ? 1 : 0,
          nodeModel?.manifestRoot ?? null,
          JSON.stringify(offerTerms(this.env, input.offer)),
          error ? error.status : null,
          error ? (p.utilAtStart < 1 ? 1 : 0) : null,
          input.traffic ?? null,
          input.account,
        ),
    ];
    // A keep-warm request is nobody's: no body for the verifier to recount, and not a request served.
    const warm = input.traffic === "warm";
    if (!warm) logged.push(db.prepare("INSERT OR REPLACE INTO request_bodies (id, request, response, created_at) VALUES (?, ?, ?, ?)").bind(input.requestId, JSON.stringify(feedRequest), feedResponse ? JSON.stringify(feedResponse) : null, input.created * 1000));
    // The all-time counters go first and skip a request id already logged. Should they fail (a gateway deployed before
    // migration 0016), the request is still logged without them.
    const counted = countRequest(db, { id: input.requestId, ok: status === "ok", promptTokens: r?.promptTokens ?? null, completionTokens: r?.completionTokens ?? null, billedMicro: billed, at: input.created * 1000 });
    // The timing statement and the spans go in their own write (migrations 0022 and 0026), so a database without the
    // columns still logs the request.
    const clocks = [timingStatement ? JSON.stringify(timingStatement) : null, input.spans ? JSON.stringify(input.spans) : null];
    const timed = () => (clocks.some((x) => x) ? db.prepare("UPDATE requests SET timing_sig = ?, gw_spans = ? WHERE id = ?").bind(...clocks, input.requestId).run().catch((e) => console.error("timing", String(e))) : undefined);
    this.ctx.waitUntil(
      db
        .batch(warm ? logged : [counted, ...logged])
        .catch(() => db.batch(logged))
        .then(timed)
        .then(() => this.flushStats())
        .catch(() => undefined),
    );
    this.schedulePerfWrite();
  }

  /**
   * Update the router's moving averages from a checked response, using only what the gateway saw: prefill rate from
   * the uncached prompt tokens over the time to the first relayed token, and the per-token decode gap normalised to an
   * idle node (the router scales it back up by the load it expects).
   */
  private learn(p: Pending, r: ReceiptV1): void {
    const prefillTokens = r.promptTokens - Math.min(r.cachedTokens, r.promptTokens);
    if (p.firstTokenAt !== null && prefillTokens >= MIN_PREFILL_SAMPLE) {
      const ms = Math.max(1, p.firstTokenAt - p.dispatchedAt);
      this.perf.prefillTps = ewma(this.perf.prefillTps, (prefillTokens * 1000) / ms);
    }
    if (p.firstTokenAt !== null && p.lastTokenAt !== null && r.completionTokens >= MIN_DECODE_SAMPLE) {
      const gap = (p.lastTokenAt - p.firstTokenAt) / (r.completionTokens - 1);
      this.perf.gapMs = ewma(this.perf.gapMs, gap / (1 + LOAD_SLOWDOWN * p.utilAtStart));
    }
    const stall = p95(p.frameGaps);
    if (stall !== null) this.perf.stallP95Ms = ewma(this.perf.stallP95Ms, stall);
  }

  /** The node's last engine stats (StatusFrame.stats): waiting requests and KV cache use. */
  private engineStats: { waiting: number; kvUsage: number | null } | null = null;

  /**
   * Write inflight and the moving averages to the directory, at most once per PERF_WRITE_MS, trailing writes kept.
   * `urgent` writes at once: a full node that freed a slot.
   */
  private schedulePerfWrite(urgent = false): void {
    if (this.perf.timer) {
      if (!urgent) return;
      clearTimeout(this.perf.timer);
      this.perf.timer = null;
    }
    const wait = urgent ? 0 : Math.max(0, this.perf.lastWrite + PERF_WRITE_MS - Date.now());
    this.perf.timer = setTimeout(() => {
      this.perf.timer = null;
      this.perf.lastWrite = Date.now();
      const l = this.link();
      if (!l) return;
      const round = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
      this.ctx.waitUntil(
        this.env.DB.prepare("UPDATE endpoints SET inflight = ?, prefill_tps = COALESCE(?, prefill_tps), decode_gap_ms = COALESCE(?, decode_gap_ms), gap_p95_ms = COALESCE(?, gap_p95_ms), queued = ?, kv_usage = ? WHERE signer = ?")
          .bind(this.pending.size, round(this.perf.prefillTps), round(this.perf.gapMs), round(this.perf.stallP95Ms), this.engineStats?.waiting ?? 0, this.engineStats?.kvUsage ?? null, l.signer)
          .run()
          .catch(() => undefined),
      );
    }, wait);
  }

  /**
   * Leg 2 (lane M's ProviderLedger): credit the provider's share of a checked response, or withhold a faulty one so it
   * is never paid. A credit can return the next cumulative voucher, which goes straight to a connected node.
   */
  private async leg2(provider: string, op: "credit" | "withhold", requestId: string, amount: bigint, reason = ""): Promise<void> {
    try {
      const pl = this.env.PROVIDER_LEDGER.get(this.env.PROVIDER_LEDGER.idFromName(provider));
      if (op === "withhold") {
        await pl.withhold(provider, requestId, amount.toString(), reason);
        return;
      }
      if (amount <= 0n) return;
      const voucher = await pl.credit(provider, requestId, amount.toString());
      if (voucher) this.link()?.send(voucher);
    } catch (e) {
      console.error("leg2", op, provider, requestId, String(e));
    }
  }

  /** Put what the request was billed in place of what it reserved of the provider's probation cap. */
  private async settleProbation(provider: string, signer: string, input: ServeInput, billed: bigint): Promise<void> {
    try {
      await this.env.PROVIDER_LEDGER.get(this.env.PROVIDER_LEDGER.idFromName(provider)).settleProbation(provider, reservationId(input.requestId, signer), billed.toString(), input.created * 1000);
    } catch (e) {
      console.error("probation cap", provider, input.requestId, String(e));
    }
  }

  /**
   * Notice a change on chain (a registration signed in a wallet, a new price, stake, a suspension) while the node stays
   * connected, without anyone telling the gateway. One signature lookup per check; the registry is read only when the
   * provider's account has a transaction this connection has not seen.
   */
  private async watchChain(ws: WebSocket): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment;
    const now = Date.now();
    if (a.phase !== "ready" || !a.provider || !a.signer || this.houseRegistration(a.provider, a.signer)) return;
    if (now - (a.chainAt ?? 0) < chainWatchMs(a.status, now - a.connectedAt)) return;
    // Taken before the calls, so the pings that arrive meanwhile do not start another.
    ws.serializeAttachment({ ...a, chainAt: now } satisfies Attachment);
    const env = this.env as Env & RegistryEnv;
    try {
      const tx = await latestProviderTx(env, a.provider);
      if (!tx || tx === a.chainTx) return;
      if (!(await syncRegistry(env, a.provider))) return;
      ws.serializeAttachment({ ...(ws.deserializeAttachment() as Attachment), chainTx: tx } satisfies Attachment);
      await this.refreshRegistration();
    } catch (e) {
      console.log(`chain watch ${a.provider}: ${String(e)}`);
    }
  }

  private lastSeenWrite = 0;

  /** Keep the directory's last_seen fresh for idle nodes, at most one D1 write per node every 5 minutes. */
  private async heartbeat(a: Attachment): Promise<void> {
    const now = Date.now();
    if (!a.signer || now - this.lastSeenWrite < LAST_SEEN_WRITE_MS) return;
    this.lastSeenWrite = now;
    await this.env.DB.prepare("UPDATE endpoints SET last_seen = ?, connected = 1, inflight = ? WHERE signer = ?").bind(now, this.pending.size, a.signer).run();
  }

  private recordStats(model: string, ttftMs: number, completionTokens: number, decodeMs: number): void {
    const s: { ttft: number[]; tps: number[]; seeded?: boolean } = this.stats.by.get(model) ?? { ttft: [], tps: [] };
    this.stats.by.set(model, s);
    s.ttft.push(ttftMs);
    if (decodeMs > 0 && completionTokens > 1) s.tps.push((completionTokens * 1000) / decodeMs);
    if (s.ttft.length > 200) s.ttft.shift();
    if (s.tps.length > 200) s.tps.shift();
  }

  /**
   * The samples live in memory, and an idle object loses them: its next request, often a cold one, would then be the
   * endpoint's whole median, and the router goes by that median. Start from the latest requests in the log instead.
   */
  private async seedStats(provider: string, signer: string, model: string, s: { ttft: number[]; seeded?: boolean }): Promise<void> {
    if (s.seeded) return;
    const { results } = await this.env.DB.prepare(
      "SELECT ttft_ms FROM requests WHERE provider = ? AND created_at > ? AND signer = ? AND model = ? AND status = 'ok' AND ttft_ms IS NOT NULL AND traffic IS NOT 'warm' ORDER BY created_at DESC LIMIT ?",
    )
      .bind(provider, Date.now() - SEED_WINDOW_MS, signer, model, SEED_SAMPLES)
      .all<{ ttft_ms: number }>();
    // The log already holds the samples taken since the restart.
    if (results.length >= s.ttft.length) s.ttft = results.map((r) => r.ttft_ms).reverse();
    s.seeded = true;
  }

  private async flushStats(): Promise<void> {
    const now = Date.now();
    if (now - this.stats.lastFlush < 60_000 || !this.stats.by.size) return;
    this.stats.lastFlush = now;
    const median = (xs: number[]) => {
      const s = [...xs].sort((x, y) => x - y);
      return s.length ? s[Math.floor(s.length / 2)]! : null;
    };
    const a = this.link();
    if (!a) return;
    for (const [model, s] of this.stats.by) await this.seedStats(a.provider, a.signer, model, s);
    await this.env.DB.batch([...this.stats.by].map(([model, s]) => this.env.DB.prepare("UPDATE endpoints SET ttft_p50_ms = ?, tps_p50 = COALESCE(?, tps_p50), last_seen = ? WHERE signer = ? AND model = ?").bind(median(s.ttft), median(s.tps), now, a.signer, model)));
  }
}
