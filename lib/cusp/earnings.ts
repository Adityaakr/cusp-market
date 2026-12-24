/**
 * What a provider earns: tokens served times the provider's own posted price. The buyer pays CUSP's 2% and the model
 * developer's 1% on top (docs/spec.md section 7), so nothing is taken from this figure. Used by the calculator on the
 * home page and /providers. It multiplies the numbers a person picks; it predicts nothing.
 */

/** What buyers pay over the provider's price, before any royalty a claimed model adds. */
export const BUYER_FEE_BPS = 300;

/** The prices the docs use as an example (USDC per 1M tokens), shown when a model has no live offer. */
export const EXAMPLE_PRICE = { in: 0.05, out: 0.2 } as const;

/** Slider stops for tokens a day. */
export const TOKEN_STOPS = [100_000, 200_000, 500_000, 1e6, 2e6, 5e6, 10e6, 20e6, 50e6, 100e6, 200e6, 500e6, 1e9] as const;

export interface EarningsInput {
  /** Tokens served in a day. */
  tokensIn: number;
  tokensOut: number;
  /** The provider's posted price, USDC per 1M tokens. */
  priceIn: number;
  priceOut: number;
  /** What the machine costs to run, USD per hour (0 when you own it). */
  costPerHour?: number;
}

export interface Earnings {
  input: number;
  output: number;
  /** Earned in a day. */
  day: number;
  /** Machine cost in a day. */
  cost: number;
  /** Earned in 30 days, after the machine cost. */
  month: number;
  /** Output speed needed around the clock to serve this many tokens. */
  outputPerSecond: number;
}

const amount = (n: number | undefined) => (n !== undefined && Number.isFinite(n) && n > 0 ? n : 0);

export function earnings(i: EarningsInput): Earnings {
  const input = (amount(i.tokensIn) / 1e6) * amount(i.priceIn);
  const output = (amount(i.tokensOut) / 1e6) * amount(i.priceOut);
  const day = input + output;
  const cost = amount(i.costPerHour) * 24;
  return { input, output, day, cost, month: (day - cost) * 30, outputPerSecond: amount(i.tokensOut) / 86_400 };
}

/** 500K, 20M, 1B. */
export const tokens = (n: number) => (n >= 1e9 ? `${n / 1e9}B` : n >= 1e6 ? `${n / 1e6}M` : `${n / 1e3}K`);

/** Two decimals, more below a cent, with a real minus sign and thousands separators. */
export function usdc(n: number): string {
  const v = Math.abs(n);
  const digits = v > 0 && v < 0.01 ? 4 : 2;
  const s = v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return n < 0 && Number(v.toFixed(digits)) > 0 ? `−${s}` : s;
}

export interface PricedOffer {
  model: string;
  providerIn: number | null;
  providerOut: number | null;
}

/** The lowest live offer for a model by output price, or null when nobody offers it now. */
export function lowestOffer<T extends PricedOffer>(offers: T[], model: string): (T & { providerIn: number; providerOut: number }) | null {
  const priced = offers.filter((o): o is T & { providerIn: number; providerOut: number } => o.model === model && o.providerIn !== null && o.providerOut !== null);
  return priced.sort((a, b) => a.providerOut - b.providerOut || a.providerIn - b.providerIn)[0] ?? null;
}
