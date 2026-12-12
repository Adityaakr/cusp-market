import { PublicKey } from "@solana/web3.js";

import type { CuspClient } from "./client";
import { HEADERS } from "./constants";
import { signVoucher, verifyVoucher, type SigningKey, type Voucher } from "./crypto";
import { decodeReceipt, requestHash, verifyReceipt, type ReceiptCheck, type SignedReceipt } from "./receipt";
import { signRequest } from "./request-auth";

/** A model the gateway can route to, with the providers selling it and their live blocks. */
export interface GatewayModel {
  id: string;
  object: "model";
  owned_by: string;
  cusp: {
    model: string;
    weightsHash: string;
    developer: string;
    devShareBps: number;
    /** True when the model is served by the labeled local stub, not a real LLM. */
    stub: boolean;
    providers: { provider: string; name: string; scoreBps: number; healthy: boolean; blocks: string[] }[];
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  temperature?: number;
  seed?: number;
}

export interface ChatCompletion {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: { index: number; message: ChatMessage; finish_reason: string }[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  cusp?: {
    receipt: SignedReceipt;
    channel: string;
    owed: string;
    provider: string;
    providerName?: string;
    stub: boolean;
    /** Providers that failed this request before one served it, and whether each was recorded as a miss. */
    misses?: { provider: string; channel: string; tokens: string; reason: string; kind?: string; miss?: boolean }[];
    /** Token counts: the provider's (signed in the receipt), the gateway's own, and the lower one that was billed. */
    metering?: { provider: string; gateway: string | null; billed: string; flagged: boolean };
    /** How this model's output is checked: against a reference output, or not yet at all. */
    verification?: "reference-match" | "not-verified";
  };
}

export interface ChatResult {
  completion: ChatCompletion;
  text: string;
  receipt: SignedReceipt;
  verification: ReceiptCheck;
  channel: string;
  /** Cumulative tokens owed on `channel` after this request; the session signed a voucher for exactly this. */
  owed: bigint;
  voucher: Voucher;
}

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`gateway returned ${status}: ${typeof body === "string" ? body : JSON.stringify(body)}`);
    this.name = "GatewayError";
  }
}

/**
 * What a session keeps between restarts: its own signed vouchers, and the requests it sent that it has not yet paid
 * for. Everything in it is checked on load (voucher signatures against the session's own key), so a tampered store
 * can only lose state, never invent it.
 */
export interface SessionState {
  vouchers: Voucher[];
  /** Request hashes sent but not yet covered by a voucher (written before the request goes out). */
  inflight: { requestHash: string; at: number }[];
}

export interface VoucherStore {
  load(): SessionState | null | Promise<SessionState | null>;
  save(state: SessionState): void | Promise<void>;
}

/** A store that lives as long as the process; pass the same instance to a new session to model a restart. */
export class MemoryVoucherStore implements VoucherStore {
  private state: SessionState | null = null;
  load(): SessionState | null {
    return this.state ? JSON.parse(JSON.stringify(this.state)) : null;
  }
  save(state: SessionState): void {
    this.state = JSON.parse(JSON.stringify(state));
  }
}

export interface GatewaySessionOptions {
  /** Gateway origin, e.g. http://127.0.0.1:18080. */
  gatewayUrl: string;
  /** Owner of the buyer's channels. */
  owner: PublicKey;
  /** The channels' voucher signer (often a session key held by the agent). It also signs every request. */
  signer: SigningKey;
  /** When given, receipts are also checked against the chain: registered receipt key and reference weights. */
  verifyWith?: CuspClient;
  /** Where the session keeps its vouchers and in-flight requests across restarts. */
  store?: VoucherStore;
  fetchImpl?: typeof fetch;
}

/** What the gateway holds for a channel: the latest voucher it accepted and any usage that voucher does not cover. */
export interface ChannelVoucherState {
  channel: string;
  voucher: Voucher | null;
  owed: string;
  pending: { requestHash: string; billed: string; receipt: SignedReceipt }[];
}

/**
 * The buyer's side of the gateway. Each request is signed by the session key and carries the vouchers signed so far;
 * each response carries a provider-signed receipt. The session verifies the receipt, checks the metered tokens
 * against it, and only then signs a voucher for the new cumulative total and hands it to the gateway.
 *
 * Requests go one at a time: a self-custody channel extends credit for one request, so the session waits for each
 * voucher before sending the next. A session that restarts resumes from its own latest signed voucher.
 */
export class CuspGatewaySession {
  private readonly owed = new Map<string, bigint>();
  private readonly latest = new Map<string, Voucher>();
  private inflight: SessionState["inflight"] = [];
  private readonly signerCache = new Map<string, PublicKey[]>();
  private readonly weightsCache = new Map<string, string>();
  private readonly f: typeof fetch;
  private queue: Promise<unknown> = Promise.resolve();
  private loaded: Promise<void> | null = null;
  readonly receipts: SignedReceipt[] = [];

  constructor(readonly opts: GatewaySessionOptions) {
    this.f = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private url(path: string): string {
    // Accept the base URL with or without the OpenAI-style /v1 suffix.
    return `${this.opts.gatewayUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}${path}`;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "content-type": "application/json",
      [HEADERS.buyer]: this.opts.owner.toBase58(),
      [HEADERS.vouchers]: JSON.stringify([...this.latest.values()]),
      ...extra,
    };
  }

  /** Headers for a request that spends: the buyer, the vouchers so far, the pin, and the request signature. */
  private signedHeaders(method: string, path: string, body: string, channel: string | null): Record<string, string> {
    const auth = signRequest(this.opts.signer, { method, path, owner: this.opts.owner.toBase58(), channel, body });
    return this.headers({ [HEADERS.auth]: auth, ...(channel ? { [HEADERS.channel]: channel } : {}) });
  }

  /** Vouchers signed so far, one per channel, each for the full cumulative usage. */
  vouchers(): Voucher[] {
    return [...this.latest.values()];
  }

  owedOn(channel: string): bigint {
    return this.owed.get(channel) ?? 0n;
  }

  /**
   * Adopt vouchers this session's key signed earlier (from a store, or read back from the gateway). Each must verify
   * against the session's own key; the highest per channel wins. Returns how many were adopted.
   */
  restore(vouchers: Voucher[]): number {
    let n = 0;
    for (const v of vouchers) {
      let ok = false;
      try {
        ok = verifyVoucher(v, this.opts.signer.publicKey);
      } catch {
        ok = false;
      }
      if (!ok) continue;
      const cum = BigInt(v.cumulative);
      if (cum >= (this.owed.get(v.channel) ?? 0n)) {
        this.owed.set(v.channel, cum);
        this.latest.set(v.channel, v);
        n++;
      }
    }
    return n;
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      const s = await this.opts.store?.load();
      if (!s) return;
      this.restore(s.vouchers ?? []);
      this.inflight = (s.inflight ?? []).slice(-16);
    })();
    return this.loaded;
  }

  private async persist(): Promise<void> {
    await this.opts.store?.save({ vouchers: this.vouchers(), inflight: this.inflight });
  }

  /**
   * Resume a channel after a restart. The gateway returns the latest voucher it holds for the channel; the session
   * adopts it only if its own key signed it. Usage the voucher does not cover is paid only for requests this
   * session recorded as sent (its store's in-flight list), each with a valid provider receipt.
   */
  async resume(channel: string): Promise<void> {
    await this.load();
    const st = await this.readBack(channel);
    const covered = this.owed.get(channel) ?? 0n;
    const owed = BigInt(st.owed);
    if (owed <= covered) {
      this.owed.set(channel, covered);
      await this.persist();
      return;
    }
    // Usage past the voucher: pay it only for requests this session sent and recorded.
    let sum = covered;
    const mine = new Set(this.inflight.map((i) => i.requestHash));
    for (const p of st.pending) {
      if (!mine.has(p.requestHash) || p.receipt.receipt.requestHash !== p.requestHash) {
        throw new Error(`channel ${channel} has usage this session did not send (request ${p.requestHash.slice(0, 12)}…); not signing for it`);
      }
      const expect: Parameters<typeof verifyReceipt>[1] = { requestHash: p.requestHash };
      if (this.opts.verifyWith) {
        expect.receiptSigners = await this.receiptSigners(p.receipt.receipt.provider);
        expect.weightsHash = await this.weights(p.receipt.receipt.model);
      }
      const check = verifyReceipt(p.receipt, expect);
      const billed = BigInt(p.billed);
      if (!check.ok || billed > BigInt(p.receipt.receipt.totalTokens)) throw new Error(`pending receipt on ${channel} failed verification`);
      sum += billed;
    }
    if (sum !== owed) throw new Error(`gateway says ${owed} tokens are owed on ${channel}; this session can account for ${sum}`);
    const voucher = signVoucher(this.opts.signer, new PublicKey(channel), owed);
    this.owed.set(channel, owed);
    this.latest.set(channel, voucher);
    this.inflight = this.inflight.filter((i) => !st.pending.some((p) => p.requestHash === i.requestHash));
    await this.persist();
    await this.deliver([voucher]);
  }

  /**
   * Requests recorded as sent but never paid (the session stopped between serving and signing): resume the pinned
   * channel, or every channel this session knows, so the served ones are paid and the rest forgotten.
   */
  private async settleInflight(pinned?: string): Promise<void> {
    const targets = pinned ? [pinned] : [...this.latest.keys()];
    for (const ch of targets) await this.resume(ch);
    const known = new Set(this.latest.keys());
    if (targets.length >= known.size) {
      this.inflight = [];
      await this.persist();
    }
  }

  /** Read the gateway's state for a channel and adopt its voucher if this session's key signed it. */
  private async readBack(channel: string): Promise<ChannelVoucherState> {
    const path = "/cusp/voucher";
    const query = `?channel=${encodeURIComponent(channel)}`;
    const r = await this.f(this.url(path + query), { method: "GET", headers: this.signedHeaders("GET", path, "", channel) });
    const text = await r.text();
    if (!r.ok) throw new GatewayError(r.status, safeJson(text));
    const st = JSON.parse(text) as ChannelVoucherState;
    if (st.voucher && st.voucher.channel === channel) this.restore([st.voucher]);
    return st;
  }

  async models(): Promise<GatewayModel[]> {
    const r = await this.f(this.url("/v1/models"));
    const j = (await r.json()) as { data: GatewayModel[] };
    return j.data;
  }

  /** One chat completion. Calls on one session run one at a time, in order. */
  chat(body: ChatRequest, opts: { channel?: string } = {}): Promise<ChatResult> {
    const run = this.queue.then(() => this.chatNow(body, opts));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async chatNow(body: ChatRequest, opts: { channel?: string }): Promise<ChatResult> {
    await this.load();
    if (opts.channel && !this.owed.has(opts.channel)) await this.resume(opts.channel);
    else if (this.inflight.length > 0) await this.settleInflight(opts.channel);
    const raw = JSON.stringify(body);
    const rh = requestHash(body);
    // Write ahead: a restart between serving and signing can then still recognise this request as its own.
    this.inflight = [...this.inflight, { requestHash: rh, at: Date.now() }].slice(-16);
    await this.persist();
    const path = "/v1/chat/completions";
    const r = await this.f(this.url(path), { method: "POST", headers: this.signedHeaders("POST", path, raw, opts.channel ?? null), body: raw });
    const text = await r.text();
    const json = safeJson(text);
    if (!r.ok) {
      this.inflight = this.inflight.filter((i) => i.requestHash !== rh);
      await this.persist();
      throw new GatewayError(r.status, json);
    }
    return this.accept(body, json as ChatCompletion, r.headers);
  }

  /** Verify a served response, then sign and deliver the voucher for it. */
  private async accept(body: ChatRequest, completion: ChatCompletion, headers: Headers): Promise<ChatResult> {
    const rawReceipt = headers.get(HEADERS.receipt);
    const receipt = rawReceipt ? decodeReceipt(rawReceipt) : completion.cusp?.receipt;
    const channel = headers.get(HEADERS.paidChannel) ?? completion.cusp?.channel;
    const owedHeader = headers.get(HEADERS.owed) ?? completion.cusp?.owed;
    if (!receipt || !channel || !owedHeader) throw new Error("gateway response carries no CUSP receipt");
    const content = completion.choices[0]?.message.content ?? "";
    const expect: Parameters<typeof verifyReceipt>[1] = { model: body.model, requestHash: requestHash(body), responseText: content };
    if (this.opts.verifyWith) {
      expect.receiptSigners = await this.receiptSigners(receipt.receipt.provider);
      expect.weightsHash = await this.weights(receipt.receipt.model);
    }
    const verification = verifyReceipt(receipt, expect);
    // A channel this session has not used since it started: its earlier usage is covered by a voucher this key
    // signed (the gateway serves no channel with unpaid usage), so read that voucher back.
    if (!this.owed.has(channel)) await this.readBack(channel).catch(() => undefined);
    const owed = BigInt(owedHeader);
    // The gateway bills the lower of the provider's count and its own; never more than the provider signed for.
    const receiptTotal = BigInt(receipt.receipt.totalTokens);
    const billed = completion.cusp?.metering ? BigInt(completion.cusp.metering.billed) : receiptTotal;
    const meteredOk = () => owed - (this.owed.get(channel) ?? 0n) === billed && billed <= receiptTotal && billed > 0n;
    // A saved voucher can be older than the latest one this key signed (another tab, a lost save): read the latest
    // back and check again. Only a voucher this session's key signed is adopted, so the gateway cannot shift the count.
    if (!meteredOk()) await this.readBack(channel).catch(() => undefined);
    verification.checks.push({ name: "metered tokens", ok: meteredOk(), detail: `${owed - (this.owed.get(channel) ?? 0n)}` });
    verification.ok = verification.checks.every((c) => c.ok);
    if (!verification.ok) {
      throw new Error(`receipt failed verification: ${verification.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);
    }
    const voucher = signVoucher(this.opts.signer, new PublicKey(channel), owed);
    this.owed.set(channel, owed);
    this.latest.set(channel, voucher);
    this.receipts.push(receipt);
    const rh = requestHash(body);
    this.inflight = this.inflight.filter((i) => i.requestHash !== rh);
    await this.persist();
    await this.deliver([voucher]);
    return { completion, text: content, receipt, verification, channel, owed, voucher };
  }

  /** Hand vouchers to the gateway, which settles them on chain in batches. */
  async deliver(vouchers: Voucher[] = this.vouchers()): Promise<void> {
    const r = await this.f(this.url("/cusp/vouchers"), { method: "POST", headers: this.headers(), body: JSON.stringify({ vouchers }) });
    if (!r.ok) throw new GatewayError(r.status, await r.text());
  }

  /**
   * A `fetch` for OpenAI-compatible clients: `new OpenAI({ baseURL: gateway + "/v1", apiKey: "cusp", fetch: session.fetch })`.
   * Chat completions go through `chat` (signing, verification and vouchers included); everything else passes through.
   */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.endsWith("/chat/completions") || (init?.method ?? "GET").toUpperCase() !== "POST") return this.f(input, init);
    const body = JSON.parse(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as ArrayBuffer)) as ChatRequest & { stream?: boolean };
    if (body.stream) throw new Error("CUSP gateway sessions do not stream yet; call without stream: true");
    try {
      const res = await this.chat(body);
      return new Response(JSON.stringify(res.completion), { status: 200, headers: { "content-type": "application/json" } });
    } catch (e) {
      // Surface gateway errors as HTTP errors (an APIError in the OpenAI SDK), not as connection failures, and
      // ask the client not to retry: the gateway has already failed over across every provider.
      if (e instanceof GatewayError) {
        const payload = typeof e.body === "string" ? JSON.stringify({ error: { message: e.body } }) : JSON.stringify(e.body);
        return new Response(payload, { status: e.status, headers: { "content-type": "application/json", "x-should-retry": "false" } });
      }
      throw e;
    }
  };

  private async receiptSigners(provider: string): Promise<PublicKey[] | undefined> {
    if (!this.signerCache.has(provider)) {
      const p = await this.opts.verifyWith!.getProvider(new PublicKey(provider));
      if (p) this.signerCache.set(provider, p.receiptSigners);
    }
    return this.signerCache.get(provider);
  }

  private async weights(modelId: string): Promise<string | undefined> {
    if (!this.weightsCache.has(modelId)) {
      const m = await this.opts.verifyWith!.getModel(modelId);
      if (m) this.weightsCache.set(modelId, m.weightsHash);
    }
    return this.weightsCache.get(modelId);
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
