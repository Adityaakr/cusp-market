import { PublicKey } from "@solana/web3.js";

import type { CuspClient } from "./client";
import { HEADERS } from "./constants";
import { signVoucher, type SigningKey, type Voucher } from "./crypto";
import { decodeReceipt, requestHash, verifyReceipt, type ReceiptCheck, type SignedReceipt } from "./receipt";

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
    /** Providers that failed this request before one served it; each is recorded as a miss. */
    misses?: { provider: string; channel: string; tokens: string; reason: string }[];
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

export interface GatewaySessionOptions {
  /** Gateway origin, e.g. http://127.0.0.1:18080. */
  gatewayUrl: string;
  /** Owner of the buyer's channels. */
  owner: PublicKey;
  /** The channels' voucher signer (often a session key held by the agent). */
  signer: SigningKey;
  /** When given, receipts are also checked against the chain: registered receipt key and reference weights. */
  verifyWith?: CuspClient;
  fetchImpl?: typeof fetch;
}

/**
 * The buyer's side of the gateway. Each request carries the vouchers signed so far; each response carries a
 * provider-signed receipt. The session verifies the receipt, checks the metered tokens against it, and only then
 * signs a voucher for the new cumulative total and hands it to the gateway.
 */
export class CuspGatewaySession {
  private readonly owed = new Map<string, bigint>();
  private readonly latest = new Map<string, Voucher>();
  private readonly signerCache = new Map<string, PublicKey[]>();
  private readonly weightsCache = new Map<string, string>();
  private readonly f: typeof fetch;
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

  /** Vouchers signed so far, one per channel, each for the full cumulative usage. */
  vouchers(): Voucher[] {
    return [...this.latest.values()];
  }

  owedOn(channel: string): bigint {
    return this.owed.get(channel) ?? 0n;
  }

  async models(): Promise<GatewayModel[]> {
    const r = await this.f(this.url("/v1/models"));
    const j = (await r.json()) as { data: GatewayModel[] };
    return j.data;
  }

  async chat(body: ChatRequest, opts: { channel?: string } = {}): Promise<ChatResult> {
    const r = await this.f(this.url("/v1/chat/completions"), {
      method: "POST",
      headers: this.headers(opts.channel ? { [HEADERS.channel]: opts.channel } : {}),
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    if (!r.ok) throw new GatewayError(r.status, json);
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
    const owed = BigInt(owedHeader);
    const prev = this.owed.get(channel) ?? 0n;
    const metered = owed - prev;
    verification.checks.push({ name: "metered tokens", ok: metered === BigInt(receipt.receipt.totalTokens), detail: `${metered}` });
    verification.ok = verification.checks.every((c) => c.ok);
    if (!verification.ok) {
      throw new Error(`receipt failed verification: ${verification.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);
    }
    const voucher = signVoucher(this.opts.signer, new PublicKey(channel), owed);
    this.owed.set(channel, owed);
    this.latest.set(channel, voucher);
    this.receipts.push(receipt);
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
   * Chat completions go through `chat` (verification and vouchers included); everything else passes through.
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
