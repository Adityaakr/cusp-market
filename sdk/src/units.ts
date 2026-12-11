import { BPS, TOKENS_PER_PRICE_UNIT } from "./constants";

/** Whole USDC to micro-USDC. Accepts decimals as a string to avoid float error: usdc("0.30"). */
export function usdc(amount: number | string): bigint {
  const s = typeof amount === "number" ? amount.toFixed(6) : amount;
  const [whole, frac = ""] = s.split(".");
  const sign = whole.startsWith("-") ? -1n : 1n;
  return sign * (BigInt(whole.replace("-", "") || "0") * 1_000_000n + BigInt((frac + "000000").slice(0, 6)));
}

/** Micro-USDC to a dollar string with all six decimals, trailing zeros trimmed to cents. */
export function formatUsdc(micro: bigint | number, opts: { decimals?: number } = {}): string {
  const v = BigInt(micro);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000n;
  let frac = (a % 1_000_000n).toString().padStart(6, "0");
  if (opts.decimals !== undefined) frac = frac.slice(0, opts.decimals);
  else frac = frac.replace(/0{1,4}$/, "").padEnd(2, "0");
  return `${neg ? "-" : ""}$${whole.toLocaleString("en-US")}${frac ? "." + frac : ""}`;
}

/** A per-1M-token price in dollars to the on-chain unit (micro-USDC per 1M tokens): pricePerM("0.30") = 300_000n. */
export function pricePerM(dollars: number | string): bigint {
  return usdc(dollars);
}

export function formatPricePerM(price: bigint | number): string {
  return `${formatUsdc(price)}/1M`;
}

/** Millions of inference tokens to claim base units: millionTokens(1_000) = 1e9. */
export function millionTokens(m: number | bigint): bigint {
  return BigInt(m) * 1_000_000n;
}

export function formatTokens(tokens: bigint | number): string {
  const t = BigInt(tokens);
  if (t >= 1_000_000n && t % 1_000_000n === 0n) return `${(t / 1_000_000n).toLocaleString("en-US")}M tokens`;
  return `${t.toLocaleString("en-US")} tokens`;
}

/** USDC value of `tokens` at `price`, rounded down (what payouts use). */
export function valueFloor(tokens: bigint, price: bigint): bigint {
  return (tokens * price) / TOKENS_PER_PRICE_UNIT;
}

/** USDC value of `tokens` at `price`, rounded up (what payers owe). */
export function valueCeil(tokens: bigint, price: bigint): bigint {
  return (tokens * price + TOKENS_PER_PRICE_UNIT - 1n) / TOKENS_PER_PRICE_UNIT;
}

export function bpsFloor(amount: bigint, bps: number): bigint {
  return (amount * BigInt(bps)) / BigInt(BPS);
}

export function bpsCeil(amount: bigint, bps: number): bigint {
  return (amount * BigInt(bps) + BigInt(BPS) - 1n) / BigInt(BPS);
}

/** YYYYMM label for a delivery month. */
export function deliveryMonth(d: Date): number {
  return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
}

export function formatDeliveryMonth(yyyymm: number): string {
  const y = Math.floor(yyyymm / 100);
  const m = yyyymm % 100;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}
