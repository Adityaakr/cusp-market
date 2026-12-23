/**
 * Money helpers for the payment engine. Every amount is micro-USDC (6 decimals): `bigint` inside the state machines,
 * a decimal string across Durable Object RPC and in storage. Prices and fees live in `../pricing.ts`.
 */

export const MICRO_PER_USDC = 1_000_000n;
export const U64_MAX = (1n << 64n) - 1n;

/** Parse a decimal string of base units. Refuses signs, decimals, leading zeros and anything above u64. */
export function parseMicro(s: unknown, name = "amount"): bigint {
  if (typeof s === "bigint") {
    if (s < 0n || s > U64_MAX) throw new RangeError(`${name} is out of the u64 range`);
    return s;
  }
  if (typeof s !== "string" || !/^(0|[1-9]\d{0,19})$/.test(s)) throw new RangeError(`${name} must be a decimal string of base units`);
  const v = BigInt(s);
  if (v > U64_MAX) throw new RangeError(`${name} is above u64`);
  return v;
}

/** "1.234567", for messages. */
export function formatUsdc(micro: bigint): string {
  const neg = micro < 0n;
  const m = neg ? -micro : micro;
  return `${neg ? "-" : ""}${m / MICRO_PER_USDC}.${(m % MICRO_PER_USDC).toString().padStart(6, "0")}`;
}
