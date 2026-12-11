import { TOKENS_PER_PRICE_UNIT } from "./constants";
import type { ConfigView } from "./types";

/**
 * Floors for any deployment that holds real value (ARC O-2). Short close and grace windows let a buyer take back
 * claims they were already served when settlement is late; a small bond makes a provider's failure cheap.
 * Bond and advance shares are a separate product decision (K8) and are not checked here.
 */
export const REAL_MONEY_FLOORS = {
  /** Channel dispute window, settlement grace and clearing grace: at least 48 hours. */
  windowSecs: 48 * 3_600,
  /** Minimum provider bond: 1,000 USDC. */
  minProviderBond: 1_000_000_000n,
  /** Minimum sealed-bid deposit: 5 USDC, or 0.5% of the block's reserve value when that is larger. */
  minBidDeposit: 5_000_000n,
  minBidDepositBps: 50,
} as const;

/** The default the SDK sets for each window: 72 hours, the top of ARC's 48-72 h range. */
export const DEFAULT_WINDOW_SECS = 72 * 3_600;

/** The smallest sealed-bid deposit a real-money deployment should accept for a block (micro-USDC). */
export function minBidDeposit(block: { quantity: bigint; reservePrice: bigint }): bigint {
  const reserveValue = (block.quantity * block.reservePrice + TOKENS_PER_PRICE_UNIT - 1n) / TOKENS_PER_PRICE_UNIT;
  const share = (reserveValue * BigInt(REAL_MONEY_FLOORS.minBidDepositBps) + 9_999n) / 10_000n;
  return share > REAL_MONEY_FLOORS.minBidDeposit ? share : REAL_MONEY_FLOORS.minBidDeposit;
}

export type SafetyParams = Pick<ConfigView, "channelDisputeSecs" | "settleGraceSecs" | "clearGraceSecs" | "minProviderBond">;

/** Every way a protocol config falls short of the real-money floors; empty when it meets them all. */
export function realMoneyViolations(c: SafetyParams): string[] {
  const out: string[] = [];
  const w = REAL_MONEY_FLOORS.windowSecs;
  if (c.channelDisputeSecs < w) out.push(`channel dispute window ${c.channelDisputeSecs}s is under ${w}s (48 h)`);
  if (c.settleGraceSecs < w) out.push(`settlement grace ${c.settleGraceSecs}s is under ${w}s (48 h)`);
  if (c.clearGraceSecs < w) out.push(`clearing grace ${c.clearGraceSecs}s is under ${w}s (48 h)`);
  if (c.minProviderBond < REAL_MONEY_FLOORS.minProviderBond) out.push(`minimum provider bond ${c.minProviderBond} micro-USDC is under 1,000 USDC`);
  return out;
}

/** True for RPC URLs on this machine: the only place a config below the floors may run. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "::1" || h === "[::1]" || /^127\./.test(h);
  } catch {
    return false;
  }
}

/**
 * How a model's output is checked today. Only the labeled stub models can be checked against a reference output
 * (they are deterministic). Real models get no output check until statistical verification ships, so their
 * spot-check component must read "not verified", never a pass rate.
 */
export type OutputVerification = "reference-match" | "not-verified";

export function outputVerification(modelId: string): OutputVerification {
  return modelId.startsWith("cusp-stub/") ? "reference-match" : "not-verified";
}
