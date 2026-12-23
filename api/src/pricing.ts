/**
 * Prices are micro-USDC per 1M tokens (docs/spec.md section 3). The provider earns usage × offer price; the buyer
 * pays that plus the CUSP fee, the model developer share and any royalty, all in basis points of the provider price.
 */
export const BPS = 10_000n;
export const PER_PRICE_UNIT = 1_000_000n;

export interface OfferPrice {
  priceIn: bigint;
  priceOut: bigint;
  priceCached: bigint;
}

export interface Fees {
  feeBps: number;
  devShareBps: number;
  royaltyBps: number;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** What the provider earns for this usage, rounded up to the micro-USDC. */
export function providerCost(u: Usage, p: OfferPrice): bigint {
  const cached = BigInt(Math.min(u.cachedTokens, u.promptTokens));
  const uncached = BigInt(u.promptTokens) - cached;
  const numer = uncached * p.priceIn + cached * p.priceCached + BigInt(u.completionTokens) * p.priceOut;
  return ceilDiv(numer, PER_PRICE_UNIT);
}

export interface CostSplit {
  provider: bigint;
  cusp: bigint;
  developer: bigint;
  total: bigint;
}

export function splitCost(provider: bigint, f: Fees): CostSplit {
  const cusp = ceilDiv(provider * BigInt(f.feeBps), BPS);
  const developer = ceilDiv(provider * BigInt(f.devShareBps + f.royaltyBps), BPS);
  return { provider, cusp, developer, total: provider + cusp + developer };
}

export function buyerCost(u: Usage, p: OfferPrice, f: Fees): CostSplit {
  return splitCost(providerCost(u, p), f);
}

/** Rough prompt-token estimate for holds: about 3 characters a token, plus per-message overhead. Never billed. */
export function estimatePromptTokens(messages: unknown, tools: unknown): number {
  const chars = JSON.stringify(messages ?? "").length + JSON.stringify(tools ?? "").length;
  const n = Array.isArray(messages) ? messages.length : 1;
  return Math.ceil(chars / 3) + 8 * n + 16;
}

export function worstCase(promptEstimate: number, maxTokens: number, p: OfferPrice, f: Fees): bigint {
  return buyerCost({ promptTokens: promptEstimate, completionTokens: maxTokens, cachedTokens: 0 }, p, f).total;
}

/** Price per 1M tokens the buyer sees for an endpoint, fees included. */
export function displayPrice(p: OfferPrice, f: Fees): { prompt: bigint; completion: bigint; cached: bigint } {
  const k = BPS + BigInt(f.feeBps + f.devShareBps + f.royaltyBps);
  return { prompt: ceilDiv(p.priceIn * k, BPS), completion: ceilDiv(p.priceOut * k, BPS), cached: ceilDiv(p.priceCached * k, BPS) };
}
