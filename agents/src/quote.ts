/**
 * Pure quoting over a CUSP market snapshot: which resale listing an agent should buy claims from to run `tokens` of
 * inference on a model right now, and what it costs. No RPC here, so the rules are unit-tested directly.
 *
 * Rules, from the program (protocol/programs/cusp/src/instructions/resale.rs and channel.rs):
 * - claims are bought from a resale listing on a cleared block, before its delivery window ends;
 * - a channel only serves while the block's delivery window is open, so a quote needs `windowStart <= now < windowEnd`;
 * - the buyer pays `ceil(qty * price / 1e6)` micro-USDC; the resale fee comes out of that, not on top of it.
 */
import { valueCeil, type BlockView, type ListingView, type ModelView, type ProviderView } from "@cusp/sdk";

export interface MarketSnapshot {
  now: number;
  models: ModelView[];
  blocks: BlockView[];
  listings: ListingView[];
  providers: ProviderView[];
}

export interface Quote {
  modelId: string;
  listing: string;
  block: string;
  provider: string;
  providerName: string;
  /** CUSP Score in basis points (10,000 = 100). */
  providerScoreBps: number;
  /** Micro-USDC per 1M tokens. */
  pricePerM: bigint;
  /** Claims (tokens) to buy. */
  qty: bigint;
  /** Micro-USDC the buyer pays, resale fee included. */
  cost: bigint;
  windowEnd: number;
  /** Seconds the provider has to settle vouchers after a close request on this block. */
  channelDisputeSecs: number;
}

export interface QuoteRequest {
  modelId: string;
  /** Tokens of inference wanted (prompt plus completion, as CUSP meters them). */
  tokens: bigint;
  /** Refuse listings above this price (micro-USDC per 1M tokens). */
  maxPricePerM?: bigint;
  /** Refuse providers below this CUSP Score (basis points). */
  minScoreBps?: number;
}

export type QuoteResult = { ok: true; quote: Quote; alternatives: Quote[] } | { ok: false; reason: string; alternatives: Quote[] };

/** Every listing that can fill the request, cheapest first, then by provider score, then by the latest window end. */
export function quoteListings(m: MarketSnapshot, req: QuoteRequest): QuoteResult {
  if (req.tokens <= 0n) return { ok: false, reason: "tokens must be positive", alternatives: [] };
  const model = m.models.find((x) => x.modelId === req.modelId);
  if (!model) return { ok: false, reason: `model ${req.modelId} is not registered on CUSP`, alternatives: [] };
  const blocks = new Map(m.blocks.map((b) => [b.address.toBase58(), b]));
  const providers = new Map(m.providers.map((p) => [p.address.toBase58(), p]));

  const all: Quote[] = [];
  for (const l of m.listings) {
    const b = blocks.get(l.block.toBase58());
    if (!b || !b.model.equals(model.address)) continue;
    if (b.state !== "cleared" || m.now < b.windowStart || m.now >= b.windowEnd) continue;
    if (l.remaining <= 0n) continue;
    const p = providers.get(b.provider.toBase58());
    all.push({
      modelId: model.modelId,
      listing: l.address.toBase58(),
      block: b.address.toBase58(),
      provider: b.provider.toBase58(),
      providerName: p?.name ?? "unknown",
      providerScoreBps: p?.scoreBps ?? 0,
      pricePerM: l.price,
      qty: l.remaining < req.tokens ? l.remaining : req.tokens,
      cost: valueCeil(l.remaining < req.tokens ? l.remaining : req.tokens, l.price),
      windowEnd: b.windowEnd,
      channelDisputeSecs: b.channelDisputeSecs,
    });
  }
  all.sort((a, b) => (a.pricePerM !== b.pricePerM ? (a.pricePerM < b.pricePerM ? -1 : 1) : b.providerScoreBps - a.providerScoreBps || b.windowEnd - a.windowEnd));

  const fits = all.filter(
    (q) => q.qty === req.tokens && (req.maxPricePerM === undefined || q.pricePerM <= req.maxPricePerM) && (req.minScoreBps === undefined || q.providerScoreBps >= req.minScoreBps),
  );
  if (fits.length > 0) return { ok: true, quote: fits[0], alternatives: all.filter((q) => q !== fits[0]) };
  if (all.length === 0) return { ok: false, reason: `no live resale listing for ${req.modelId}`, alternatives: [] };
  const why = [
    all.every((q) => q.qty < req.tokens) ? `no single listing has ${req.tokens} tokens` : null,
    req.maxPricePerM !== undefined && all.every((q) => q.pricePerM > req.maxPricePerM!) ? `every listing is above the price limit` : null,
    req.minScoreBps !== undefined && all.every((q) => q.providerScoreBps < req.minScoreBps!) ? `every provider is below the score floor` : null,
  ].filter(Boolean);
  return { ok: false, reason: why.join("; ") || "no listing meets every limit", alternatives: all };
}

/** JSON-friendly view of a quote: bigints as strings, plus dollar strings for people and LLMs. */
export function quoteJson(q: Quote) {
  return {
    ...q,
    pricePerM: q.pricePerM.toString(),
    qty: q.qty.toString(),
    cost: q.cost.toString(),
    priceUsdPerMillionTokens: microToUsd(q.pricePerM),
    costUsd: microToUsd(q.cost),
  };
}

export function microToUsd(micro: bigint): string {
  const neg = micro < 0n;
  const a = neg ? -micro : micro;
  return `${neg ? "-" : ""}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0")}`;
}
