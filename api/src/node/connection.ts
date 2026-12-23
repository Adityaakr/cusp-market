/**
 * ProviderConnection: one Durable Object per provider node, keyed by the node's receipt key (docs/spec.md section 5).
 *
 * The node dials out and holds a WebSocket here (hibernatable). The Worker hands each routed request to `/serve`.
 * The object sends a `req` frame, streams the node's chunks back to the buyer, reassembles the answer, checks the
 * node's signed receipt against the bytes it relayed, bills the buyer's account, countersigns, and records the
 * request.
 */
import { DurableObject } from "cloudflare:workers";
import { verifyHello, parseFrame, type DoneFrame, type ErrorFrame, type GatewayToNodeFrame, type HelloFrame, type NodeModel, type NodeToGatewayFrame, type ProviderStatus } from "@cusp/sdk/node-protocol";
import { countersign, publicKeyOf, receiptV1Hash, requestHashV1, responseHashV1, verifyReceiptV1, type Countersignature, type HashedRequest, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { acceptedManifest, findModel } from "../catalog/models";
import { StreamAssembler } from "../chat/assemble";
import { fees as feesOf, hexSeed, houseProviders, type Env } from "../env";
import type { Hold } from "../payments/types";
import { buyerCost, providerCost, type OfferPrice } from "../pricing";

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 20_000;
const NONCE_TTL_MS = 10 * 60_000;
const LAST_SEEN_WRITE_MS = 5 * 60_000;

export interface Attachment {
  phase: "await-hello" | "ready";
  connectedAt: number;
  expectSigner: string;
  provider?: string;
  signer?: string;
  status?: ProviderStatus;
  name?: string;
  operator?: "cusp" | "independent";
  node?: HelloFrame["node"];
  sessionId?: string;
}

export interface ServeInput {
  requestId: string;
  account: string;
  keyHash: string | null;
  model: string;
  hashed: HashedRequest;
  forward: Record<string, unknown>;
  clientStream: boolean;
  offer: { priceIn: string; priceOut: string; priceCached: string; version: number };
  hold: Hold;
  created: number;
  deadlineMs: number;
}

interface Pending {
  input: ServeInput;
  assembler: StreamAssembler;
  startedAt: number;
  /** Resolves once the first frame (chunks, done or error) arrives, so the Worker can still fail over before any byte. */
  first: { resolve: (f: "chunks" | "done" | "error") => void; promise: Promise<"chunks" | "done" | "error"> };
  writer: WritableStreamDefaultWriter<Uint8Array> | null;
  usageChunk: Record<string, unknown> | null;
  finished: Promise<FinishResult>;
  finish: (r: FinishResult) => void;
  timer: ReturnType<typeof setTimeout>;
  error: ErrorFrame | null;
  /** Set once finalize has written the last frame; the stream closes as soon as a writer exists. */
  ended: boolean;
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
  checks: { name: string; ok: boolean; detail?: string }[];
}

const enc = new TextEncoder();
const sse = (obj: unknown) => enc.encode(`data: ${typeof obj === "string" ? obj : JSON.stringify(obj)}\n\n`);

function deferred<T>(): { resolve: (v: T) => void; promise: Promise<T> } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { resolve, promise };
}

export class ProviderConnection extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  private nonces = new Map<string, number>();
  private stats = { ttft: [] as number[], tps: [] as number[], lastFlush: 0 };

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/connect") return this.acceptNode(request, url);
    if (url.pathname === "/serve" && request.method === "POST") return this.serve((await request.json()) as ServeInput);
    if (url.pathname === "/info") return Response.json(this.info());
    return new Response("not found", { status: 404 });
  }

  private socket(): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.phase === "ready") return ws;
    }
    return null;
  }

  private info(): Record<string, unknown> {
    const ws = this.socket();
    const a = ws ? (ws.deserializeAttachment() as Attachment) : null;
    return { connected: !!ws, provider: a?.provider ?? null, signer: a?.signer ?? null, status: a?.status ?? null, inflight: this.pending.size, node: a?.node ?? null };
  }

  private acceptNode(request: Request, url: URL): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected a WebSocket upgrade", { status: 426 });
    const signer = url.searchParams.get("signer") ?? "";
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ phase: "await-hello", connectedAt: Date.now(), expectSigner: signer } satisfies Attachment);
    void this.ctx.storage.setAlarm(Date.now() + HELLO_TIMEOUT_MS);
    const headers: Record<string, string> = {};
    if ((request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim()).includes("cusp-node.v1")) headers["Sec-WebSocket-Protocol"] = "cusp-node.v1";
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.phase === "await-hello" && now - a.connectedAt >= HELLO_TIMEOUT_MS) ws.close(4001, "hello timeout");
    }
  }

  private send(ws: WebSocket, f: GatewayToNodeFrame): void {
    ws.send(JSON.stringify(f));
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment;
    const f = parseFrame<NodeToGatewayFrame>(message);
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
      case "ping":
        this.send(ws, { t: "pong", ts: Date.now() });
        return this.heartbeat(a);
      case "status":
        if (f.models) {
          ws.serializeAttachment({ ...a, node: { ...a.node!, models: f.models, capacity: f.capacity } });
          await this.publish(ws.deserializeAttachment() as Attachment, true);
        }
        return;
      default:
        return;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    const live = this.ctx.getWebSockets().some((o) => o !== ws && (o.deserializeAttachment() as Attachment | null)?.phase === "ready");
    if (a?.phase !== "ready" || live) return;
    for (const id of [...this.pending.keys()]) {
      this.onError({ t: "error", id, status: 502, code: "node_disconnected", message: "the provider node disconnected", retryable: true });
    }
    if (a.signer) {
      await this.env.DB.prepare("UPDATE endpoints SET connected = 0, inflight = 0, last_seen = ? WHERE signer = ?").bind(Date.now(), a.signer).run();
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private async onHello(ws: WebSocket, a: Attachment, h: HelloFrame): Promise<void> {
    const check = verifyHello(h);
    if (!check.ok) return ws.close(4003, `hello ${check.reason}`);
    if (a.expectSigner && a.expectSigner !== h.signer) return ws.close(4003, "hello signer does not match the connect URL");
    const now = Date.now();
    for (const [n, t] of this.nonces) if (now - t > NONCE_TTL_MS) this.nonces.delete(n);
    if (this.nonces.has(h.nonce)) return ws.close(4003, "hello replayed");
    this.nonces.set(h.nonce, now);

    const reg = this.registration(h.provider, h.signer);
    // One live connection per node key: a new hello replaces the old socket.
    for (const other of this.ctx.getWebSockets()) if (other !== ws) other.close(4000, "replaced by a newer connection");
    const sessionId = crypto.randomUUID();
    const next: Attachment = { ...a, phase: "ready", provider: h.provider, signer: h.signer, status: reg.status, name: reg.name, operator: reg.operator, node: h.node, sessionId };
    ws.serializeAttachment(next);
    this.send(ws, { t: "welcome", sessionId, status: reg.status, heartbeatMs: HEARTBEAT_MS, gateway: publicKeyOf(hexSeed(this.env.GATEWAY_KEY)) });
    await this.publish(next, false);
  }

  /** Who this node is, until the program's Provider and ReceiptKey accounts are synced: house providers from config, everyone else unregistered. */
  private registration(provider: string, signer: string): { status: ProviderStatus; name: string; operator: "cusp" | "independent"; offers: Record<string, { priceIn: string; priceOut: string; priceCached: string; version: number }> } {
    const house = houseProviders(this.env).find((p) => p.provider === provider && p.signers.includes(signer));
    if (house) return { status: house.status, name: house.name, operator: house.operator, offers: house.offers };
    return { status: "unregistered", name: `node ${signer.slice(0, 6)}`, operator: "independent", offers: {} };
  }

  /** Write this node's models to the directory: routable when the manifest is accepted and an offer exists. */
  private async publish(a: Attachment, statusOnly: boolean): Promise<void> {
    if (!a.provider || !a.signer || !a.node) return;
    const reg = this.registration(a.provider, a.signer);
    const now = Date.now();
    const stmts: D1PreparedStatement[] = [];
    if (!statusOnly) stmts.push(this.env.DB.prepare("UPDATE endpoints SET connected = 0 WHERE signer = ?").bind(a.signer));
    for (const m of a.node.models as NodeModel[]) {
      const cat = findModel(m.id);
      const manifest = cat ? acceptedManifest(cat, m.manifestRoot) : undefined;
      const offer = cat ? reg.offers[cat.id] : undefined;
      let reason: string | null = null;
      if (!cat) reason = "model not in the catalogue";
      else if (!manifest) reason = "manifest root not accepted for this model";
      else if (!offer) reason = reg.status === "unregistered" ? "provider not registered on chain" : "no offer for this model";
      const routable = reason === null && (reg.status === "active" || reg.status === "probation") ? 1 : 0;
      stmts.push(
        this.env.DB.prepare(
          `INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, supports, price_in, price_out, price_cached, offer_version, status, routable, reason, capacity, inflight, connected, last_seen, engine, gpu_class)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 0, 1, ?19, ?20, ?21)
           ON CONFLICT (signer, model) DO UPDATE SET provider = ?3, name = ?4, operator = ?5, manifest_root = ?6, quantization = ?7, context_length = ?8, max_output = ?9, supports = ?10,
             price_in = ?11, price_out = ?12, price_cached = ?13, offer_version = ?14, status = ?15, routable = ?16, reason = ?17, capacity = ?18, connected = 1, last_seen = ?19, engine = ?20, gpu_class = ?21`,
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
        ),
      );
    }
    if (stmts.length) await this.env.DB.batch(stmts);
  }

  private async serve(input: ServeInput): Promise<Response> {
    const ws = this.socket();
    const a = ws ? (ws.deserializeAttachment() as Attachment) : null;
    const retry = (status: number, code: string, message: string) =>
      new Response(JSON.stringify({ error: { message, type: "provider_error", code } }), { status, headers: { "content-type": "application/json", "x-cusp-retryable": "1" } });
    if (!ws || !a?.node) return retry(503, "node_offline", "the provider node is not connected");
    if (this.pending.size >= Math.max(1, a.node.capacity)) return retry(503, "node_busy", "the provider node is at capacity");
    const nodeModel = a.node.models.find((m) => findModel(m.id)?.id === input.model);
    if (!nodeModel) return retry(503, "model_gone", "the provider node no longer serves this model");

    const first = deferred<"chunks" | "done" | "error">();
    const fin = deferred<FinishResult>();
    const p: Pending = {
      input,
      assembler: new StreamAssembler(),
      startedAt: Date.now(),
      first,
      writer: null,
      usageChunk: null,
      finished: fin.promise,
      finish: fin.resolve,
      error: null,
      ended: false,
      timer: setTimeout(() => this.onError({ t: "error", id: input.requestId, status: 504, code: "deadline", message: "the provider did not finish in time", retryable: false }), input.deadlineMs),
    };
    this.pending.set(input.requestId, p);
    this.send(ws, { t: "req", id: input.requestId, body: { ...input.forward, model: nodeModel.id }, deadlineMs: input.deadlineMs, offerVersion: input.offer.version });

    const firstKind = await first.promise;
    if (firstKind === "error" && p.assembler.chunks === 0) {
      const e = p.error!;
      return new Response(JSON.stringify({ error: { message: e.message, type: "provider_error", code: e.code } }), { status: e.status >= 400 ? e.status : 502, headers: { "content-type": "application/json", ...(e.retryable ? { "x-cusp-retryable": "1" } : {}) } });
    }

    if (!input.clientStream) {
      const r = await p.finished;
      const id = `chatcmpl-${input.requestId}`;
      const body = { ...p.assembler.completion(id, input.model, input.created), cusp: r.meta };
      return Response.json(body, { headers: this.metaHeaders(r.meta) });
    }

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    // Queue what arrived while we waited for the first frame, synchronously, so order is kept; writes queue in order.
    for (const b of this.buffered.get(input.requestId) ?? []) writer.write(b).catch(() => this.clientGone(p));
    this.buffered.delete(input.requestId);
    p.writer = writer;
    if (p.ended) writer.close().catch(() => undefined);
    return new Response(readable, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", ...this.metaHeaders(null, input) } });
  }

  private metaHeaders(meta: CuspMeta | null, input?: ServeInput): Record<string, string> {
    const a = this.socket()?.deserializeAttachment() as Attachment | undefined;
    const h: Record<string, string> = { "cusp-request-id": meta?.requestId ?? input?.requestId ?? "", "cusp-provider": a?.provider ?? "", "cusp-model": meta?.model ?? input?.model ?? "" };
    if (meta) {
      h["cusp-manifest-root"] = meta.manifestRoot;
      h["cusp-tier"] = meta.tier;
      h["cusp-cost-micro"] = meta.costMicro;
    }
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
    const ws = this.socket();
    if (ws && this.pending.has(p.input.requestId)) this.send(ws, { t: "cancel", id: p.input.requestId });
  }

  private onChunks(id: string, data: string[]): void {
    const p = this.pending.get(id);
    if (!p) return;
    for (const raw of data) {
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      p.assembler.push(chunk);
      chunk.id = `chatcmpl-${id}`;
      chunk.model = p.input.model;
      chunk.object = "chat.completion.chunk";
      chunk.created = p.input.created;
      const choices = chunk.choices as unknown[] | undefined;
      if (chunk.usage && (!choices || choices.length === 0)) {
        p.usageChunk = chunk;
        continue;
      }
      delete chunk.usage;
      this.emit(p, sse(chunk));
    }
    p.first.resolve("chunks");
  }

  private onError(f: ErrorFrame): void {
    const p = this.pending.get(f.id);
    if (!p) return;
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

  /** Check the receipt against what was relayed, bill, countersign, record, then close the stream. */
  private async finalize(p: Pending, receipt: SignedReceiptV1 | null, error: ErrorFrame | null): Promise<void> {
    if (!this.pending.has(p.input.requestId)) return;
    this.pending.delete(p.input.requestId);
    clearTimeout(p.timer);
    const ws = this.socket();
    const a = ws?.deserializeAttachment() as Attachment | undefined;
    const input = p.input;
    const ledger = this.env.LEDGER.get(this.env.LEDGER.idFromName(input.account));
    const nodeModel = a?.node?.models.find((m) => findModel(m.id)?.id === input.model);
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
      const usageMatches = !usage || ((usage.prompt_tokens ?? r.promptTokens) === r.promptTokens && (usage.completion_tokens ?? r.completionTokens) === r.completionTokens);
      checks.push({ name: "usage matches stream", ok: usageMatches });
      checks.push({ name: "offer version", ok: r.offerVersion === input.offer.version, detail: String(r.offerVersion) });
      const ok = checks.every((c) => c.ok);
      if (ok && !p.assembler.empty()) {
        const price: OfferPrice = { priceIn: BigInt(input.offer.priceIn), priceOut: BigInt(input.offer.priceOut), priceCached: BigInt(input.offer.priceCached) };
        const u = { promptTokens: r.promptTokens, completionTokens: r.completionTokens, cachedTokens: r.cachedTokens };
        const cost = buyerCost(u, price, feesOf(this.env));
        providerShare = providerCost(u, price);
        const cap = await ledger.capture(input.hold, cost.total.toString());
        billed = BigInt(cap.billedMicro);
        countersig = countersign(hexSeed(this.env.GATEWAY_KEY), { requestId: input.requestId, receiptHash: receiptV1Hash(r), billedMicro: cap.billedMicro, payer: input.account, channel: cap.channel, cumulativeMicro: cap.cumulativeMicro });
        status = "ok";
        this.recordStats(r.ttftMs, r.completionTokens, r.latencyMs - r.ttftMs);
      } else {
        await ledger.release(input.hold);
        status = ok ? "empty" : "receipt_fault";
      }
    } else {
      await ledger.release(input.hold);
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
      checks,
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
    this.ctx.waitUntil(
      this.env.DB.prepare(
        `INSERT OR REPLACE INTO requests (id, account, key_hash, provider, signer, model, status, billed_micro, provider_micro, prompt_tokens, completion_tokens, cached_tokens, ttft_ms, latency_ms, receipt_hash, tier, receipt, countersig, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        )
        .run()
        .then(() => this.flushStats())
        .catch(() => undefined),
    );
  }

  private lastSeenWrite = 0;

  /** Keep the directory's last_seen fresh for idle nodes, at most one D1 write per node every 5 minutes. */
  private async heartbeat(a: Attachment): Promise<void> {
    const now = Date.now();
    if (!a.signer || now - this.lastSeenWrite < LAST_SEEN_WRITE_MS) return;
    this.lastSeenWrite = now;
    await this.env.DB.prepare("UPDATE endpoints SET last_seen = ?, connected = 1, inflight = ? WHERE signer = ?").bind(now, this.pending.size, a.signer).run();
  }

  private recordStats(ttftMs: number, completionTokens: number, decodeMs: number): void {
    this.stats.ttft.push(ttftMs);
    if (decodeMs > 0 && completionTokens > 1) this.stats.tps.push((completionTokens * 1000) / decodeMs);
    if (this.stats.ttft.length > 200) this.stats.ttft.shift();
    if (this.stats.tps.length > 200) this.stats.tps.shift();
  }

  private async flushStats(): Promise<void> {
    const now = Date.now();
    if (now - this.stats.lastFlush < 60_000 || !this.stats.ttft.length) return;
    this.stats.lastFlush = now;
    const median = (xs: number[]) => {
      const s = [...xs].sort((x, y) => x - y);
      return s.length ? s[Math.floor(s.length / 2)]! : null;
    };
    const a = this.socket()?.deserializeAttachment() as Attachment | undefined;
    if (!a?.signer) return;
    await this.env.DB.prepare("UPDATE endpoints SET ttft_p50_ms = ?, tps_p50 = ?, last_seen = ? WHERE signer = ?").bind(median(this.stats.ttft), median(this.stats.tps), now, a.signer).run();
  }
}
