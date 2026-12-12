/**
 * CuspBuyer: the one flow every agent integration shares (Solana Agent Kit plugin, MCP server, pay.sh house buyer).
 *
 *   quote  -> pick the cheapest live resale listing that fills the request
 *   buy    -> buy_resale: USDC for claims on that block
 *   open   -> open_channel (or fund_channel) with a fresh session key as the voucher signer
 *   call   -> OpenAI-compatible chat through the CUSP gateway; every receipt is verified against the chain before the
 *             session signs a voucher for it
 *   close  -> request_close_channel; once the block's dispute period is over, close_channel returns unserved claims
 *
 * The owner wallet signs transactions only (buy, open, close). The session key signs vouchers only, so an agent that
 * leaks it can spend at most the claims deposited in that one channel.
 */
import {
  CuspGatewaySession,
  Keypair,
  PublicKey,
  type ChatCompletion,
  type ChatRequest,
  type ChatResult,
  type CuspClient,
} from "@cusp/sdk";
import { signingKeyOf } from "@cusp/sdk/node";

import { microToUsd, quoteJson, quoteListings, type MarketSnapshot, type Quote, type QuoteRequest, type QuoteResult } from "./quote";

export interface CuspBuyerOptions {
  /** A CUSP client whose wallet is the buying agent's wallet. */
  client: CuspClient;
  /** Gateway origin, with or without /v1, e.g. http://127.0.0.1:18080. */
  gatewayUrl: string;
  /** Session keys by channel, so an agent process can keep calling a channel it opened earlier. */
  sessionKeys?: SessionKeyStore;
  fetchImpl?: typeof fetch;
}

/** Where session keys live between calls. In memory by default; pass a file-backed store for long-lived agents. */
export interface SessionKeyStore {
  get(channel: string): Keypair | undefined;
  set(channel: string, kp: Keypair): void;
}

export function memoryKeyStore(): SessionKeyStore {
  const m = new Map<string, Keypair>();
  return { get: (c) => m.get(c), set: (c, k) => void m.set(c, k) };
}

export interface BuyResult {
  quote: Quote;
  signature: string;
}

export interface OpenResult {
  block: string;
  channel: string;
  /** The voucher signer registered on the channel. */
  sessionKey: string;
  deposited: bigint;
  signature: string;
  funded: "opened" | "topped-up";
}

export interface CallResult {
  text: string;
  model: string;
  channel: string;
  /** Cumulative tokens owed on the channel after this call; the session signed a voucher for exactly this. */
  owed: bigint;
  totalTokens: number;
  provider: string;
  receiptVerified: boolean;
  checks: { name: string; ok: boolean }[];
  /** The gateway's OpenAI-compatible response, CUSP receipt included. */
  completion: ChatCompletion;
}

export interface CloseResult {
  block: string;
  channel: string;
  state: "close-requested" | "closed";
  /** Unix time after which `finalize` can close the channel (dispute period over). */
  closableAt: number;
  signatures: string[];
}

export interface BuyInferenceRequest extends QuoteRequest {
  messages: ChatRequest["messages"];
  maxTokens?: number;
  temperature?: number;
}

export interface BuyInferenceResult {
  quote: ReturnType<typeof quoteJson>;
  buySignature: string;
  channel: string;
  call: ReturnType<typeof callJson>;
}

export class CuspBuyer {
  readonly client: CuspClient;
  readonly gatewayUrl: string;
  private readonly keys: SessionKeyStore;
  private readonly sessions = new Map<string, CuspGatewaySession>();
  private readonly f?: typeof fetch;

  constructor(opts: CuspBuyerOptions) {
    this.client = opts.client;
    this.gatewayUrl = opts.gatewayUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
    this.keys = opts.sessionKeys ?? memoryKeyStore();
    this.f = opts.fetchImpl;
  }

  get owner(): PublicKey {
    return this.client.walletKey;
  }

  async snapshot(): Promise<MarketSnapshot> {
    const [models, blocks, listings, providers, now] = await Promise.all([
      this.client.listModels(),
      this.client.listBlocks(),
      this.client.listListings(),
      this.client.listProviders(),
      this.client.chainTime(),
    ]);
    return { now, models, blocks, listings, providers };
  }

  /** Models registered on CUSP, with the cheapest live resale price for each (null when nothing is listed). */
  async models(): Promise<{ modelId: string; verified: boolean; cheapestPricePerM: string | null; cheapestUsdPerMillionTokens: string | null; listed: string }[]> {
    const m = await this.snapshot();
    return m.models.map((model) => {
      const r = quoteListings(m, { modelId: model.modelId, tokens: 1n });
      const all = r.ok ? [r.quote, ...r.alternatives] : r.alternatives;
      const listed = all.reduce((sum, q) => sum + listingRemaining(m, q.listing), 0n);
      return {
        modelId: model.modelId,
        verified: model.verified,
        cheapestPricePerM: all[0] ? all[0].pricePerM.toString() : null,
        cheapestUsdPerMillionTokens: all[0] ? microToUsd(all[0].pricePerM) : null,
        listed: listed.toString(),
      };
    });
  }

  async quote(req: QuoteRequest): Promise<QuoteResult> {
    return quoteListings(await this.snapshot(), req);
  }

  /** Buy the quoted claims. The price limit on chain is the quoted price, so a listing repriced since the quote fails. */
  async buy(q: Quote): Promise<BuyResult> {
    const r = await this.client.buyResale({ listing: new PublicKey(q.listing), qty: q.qty, maxPrice: q.pricePerM });
    return { quote: q, signature: r.signature };
  }

  /** Deposit `amount` claims of `block` into the owner's channel, opening it with a fresh session key if needed. */
  async open(block: string, amount: bigint): Promise<OpenResult> {
    const b = new PublicKey(block);
    const existing = await this.client.getChannel(b, this.owner);
    if (existing && existing.closeRequestedAt === 0) {
      const kp = this.keys.get(existing.address.toBase58());
      if (!kp || !kp.publicKey.equals(existing.signer)) {
        throw new Error(`channel ${existing.address.toBase58()} is open with a session key this agent does not hold; close it first`);
      }
      const r = await this.client.fundChannel({ block: b, amount });
      return { block, channel: existing.address.toBase58(), sessionKey: kp.publicKey.toBase58(), deposited: existing.deposited + amount, signature: r.signature, funded: "topped-up" };
    }
    if (existing) throw new Error(`channel ${existing.address.toBase58()} is closing; finalize it before opening a new one on this block`);
    const kp = Keypair.generate();
    const r = await this.client.openChannel({ block: b, amount, signer: kp.publicKey });
    this.keys.set(r.channel.toBase58(), kp);
    return { block, channel: r.channel.toBase58(), sessionKey: kp.publicKey.toBase58(), deposited: amount, signature: r.signature, funded: "opened" };
  }

  /** One chat completion paid from the owner's channels for this model; pin a channel to choose which. */
  async call(input: { model: string; messages: ChatRequest["messages"]; maxTokens?: number; temperature?: number; channel?: string }): Promise<CallResult> {
    const channel = input.channel ?? (await this.channelFor(input.model));
    const session = this.sessionFor(channel);
    const res: ChatResult = await session.chat(
      { model: input.model, messages: input.messages, max_tokens: input.maxTokens, temperature: input.temperature },
      { channel },
    );
    return {
      text: res.text,
      model: input.model,
      channel: res.channel,
      owed: res.owed,
      totalTokens: res.receipt.receipt.totalTokens,
      provider: res.receipt.receipt.provider,
      receiptVerified: res.verification.ok,
      checks: res.verification.checks.map((c) => ({ name: c.name, ok: c.ok })),
      completion: res.completion,
    };
  }

  /**
   * Request the close of the owner's channel on `block`. With `finalize`, also close it when the dispute period is
   * over (unserved claims go back to the owner, who can resell them).
   */
  async close(block: string, opts: { finalize?: boolean } = {}): Promise<CloseResult> {
    const b = new PublicKey(block);
    const c = await this.client.getChannel(b, this.owner);
    if (!c) throw new Error(`no channel of ${this.owner.toBase58()} on block ${block}`);
    const blk = await this.client.getBlock(b);
    const dispute = blk?.channelDisputeSecs ?? 0;
    const signatures: string[] = [];
    // Hand the gateway every voucher first, so the provider can settle what was served before the dispute ends.
    const session = this.sessions.get(c.address.toBase58());
    if (session && session.vouchers().length > 0) await session.deliver();
    let requestedAt = c.closeRequestedAt;
    if (requestedAt === 0) {
      signatures.push((await this.client.requestCloseChannel(b)).signature);
      requestedAt = (await this.client.getChannel(b, this.owner))?.closeRequestedAt ?? (await this.client.chainTime());
    }
    const closableAt = requestedAt + dispute;
    if (opts.finalize && (await this.client.chainTime()) >= closableAt) {
      signatures.push((await this.client.closeChannel(b)).signature);
      this.sessions.delete(c.address.toBase58());
      return { block, channel: c.address.toBase58(), state: "closed", closableAt, signatures };
    }
    return { block, channel: c.address.toBase58(), state: "close-requested", closableAt, signatures };
  }

  /** quote -> buy -> open -> call, in one step. The channel stays open for more calls; close it when done. */
  async buyInference(req: BuyInferenceRequest): Promise<BuyInferenceResult> {
    const q = await this.quote(req);
    if (!q.ok) throw new Error(`no quote: ${q.reason}`);
    const bought = await this.buy(q.quote);
    const opened = await this.open(q.quote.block, q.quote.qty);
    const call = await this.call({ model: req.modelId, messages: req.messages, maxTokens: req.maxTokens, temperature: req.temperature, channel: opened.channel });
    return { quote: quoteJson(q.quote), buySignature: bought.signature, channel: opened.channel, call: callJson(call) };
  }

  private sessionFor(channel: string): CuspGatewaySession {
    let s = this.sessions.get(channel);
    if (s) return s;
    const kp = this.keys.get(channel);
    if (!kp) throw new Error(`no session key for channel ${channel} in this agent; open a channel through this agent first`);
    s = new CuspGatewaySession({ gatewayUrl: this.gatewayUrl, owner: this.owner, signer: signingKeyOf(kp), verifyWith: this.client, fetchImpl: this.f });
    this.sessions.set(channel, s);
    return s;
  }

  /** The owner's open channel with the most claims left on a live block of `model` whose session key this agent holds. */
  private async channelFor(modelId: string): Promise<string> {
    const [model, owned, now] = await Promise.all([this.client.getModel(modelId), this.client.listChannels({ owner: this.owner }), this.client.chainTime()]);
    if (!model) throw new Error(`model ${modelId} is not registered on CUSP`);
    let best: { channel: string; available: bigint } | null = null;
    for (const c of owned) {
      if (c.closeRequestedAt !== 0 || !this.keys.get(c.address.toBase58())) continue;
      const b = await this.client.getBlock(c.block);
      if (!b || !b.model.equals(model.address) || b.state !== "cleared" || now < b.windowStart || now >= b.windowEnd) continue;
      if (!best || c.available > best.available) best = { channel: c.address.toBase58(), available: c.available };
    }
    if (!best) throw new Error(`no open channel for ${modelId} held by this agent; buy claims and open one first`);
    return best.channel;
  }
}

function listingRemaining(m: MarketSnapshot, listing: string): bigint {
  return m.listings.find((l) => l.address.toBase58() === listing)?.remaining ?? 0n;
}

/** A call result for tool output: the raw completion is left out (its text, tokens and receipt checks are kept). */
export function callJson(c: CallResult) {
  const { completion: _completion, ...rest } = c;
  return { ...rest, owed: c.owed.toString() };
}

export function openJson(o: OpenResult) {
  return { ...o, deposited: o.deposited.toString() };
}
