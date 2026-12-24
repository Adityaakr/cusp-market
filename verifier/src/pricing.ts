/**
 * Request cost, with the gateway's rounding (api/src/pricing.ts): the provider earns usage × offer price, rounded up
 * to the micro-USDC; the CUSP fee and the developer share are each rounded up on top. Credit notes must use the same
 * arithmetic, or they would disagree with what was billed by a micro-USDC.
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

export function providerCost(u: Usage, p: OfferPrice): bigint {
  const cached = BigInt(Math.min(u.cachedTokens, u.promptTokens));
  const uncached = BigInt(u.promptTokens) - cached;
  return ceilDiv(uncached * p.priceIn + cached * p.priceCached + BigInt(u.completionTokens) * p.priceOut, PER_PRICE_UNIT);
}

export function buyerCost(u: Usage, p: OfferPrice, f: Fees): { provider: bigint; cusp: bigint; developer: bigint; total: bigint } {
  const provider = providerCost(u, p);
  const cusp = ceilDiv(provider * BigInt(f.feeBps), BPS);
  const developer = ceilDiv(provider * BigInt(f.devShareBps + f.royaltyBps), BPS);
  return { provider, cusp, developer, total: provider + cusp + developer };
}
