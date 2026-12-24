/**
 * The daily credit faucet (POST /v1/credits/faucet): the top-up path for a signed-in wallet whose starter credits
 * ran out or never came (starter credits go to the first few new wallets per network per day).
 *
 * Abuse limits, all configurable: one claim per wallet per 24 hours, only while the wallet holds less than
 * FAUCET_BELOW_MICRO, at most FAUCET_PER_IP_PER_DAY claims per network per 24 hours, and at most FAUCET_DAILY_MICRO
 * handed out in total per 24 hours.
 */
import type { Env } from "./env";

export interface FaucetConfig {
  amountMicro: bigint;
  belowMicro: bigint;
  perIpPerDay: number;
  dailyMicro: bigint;
}

const big = (v: string | undefined, d: bigint) => (v && /^\d+$/.test(v) ? BigInt(v) : d);

export function faucetConfig(env: Env): FaucetConfig {
  const e = env as Env & { FAUCET_MICRO?: string; FAUCET_BELOW_MICRO?: string; FAUCET_PER_IP_PER_DAY?: string; FAUCET_DAILY_MICRO?: string };
  const perIp = Number(e.FAUCET_PER_IP_PER_DAY ?? 10);
  return {
    // Generous for testers: the per-wallet day is the real limit; the network total is only a backstop.
    amountMicro: big(e.FAUCET_MICRO, 5_000_000n),
    belowMicro: big(e.FAUCET_BELOW_MICRO, 1_000_000n),
    perIpPerDay: Number.isFinite(perIp) && perIp >= 0 ? perIp : 10,
    dailyMicro: big(e.FAUCET_DAILY_MICRO, 10_000_000_000n),
  };
}

export const DAY_MS = 86_400_000;

export type FaucetDecision = { ok: true; amountMicro: bigint } | { ok: false; code: "faucet_wallet_limit" | "faucet_has_credits" | "faucet_network_limit" | "faucet_daily_budget" | "faucet_off"; message: string; retryAt: number | null };

/** Whether this wallet may claim now. `lastClaimAt` is its latest claim (unix ms) or null. */
export function faucetDecision(input: { availableMicro: bigint; lastClaimAt: number | null; networkClaims: number; givenTodayMicro: bigint; now: number }, cfg: FaucetConfig): FaucetDecision {
  const usdc = (m: bigint) => (Number(m) / 1e6).toString();
  if (cfg.amountMicro <= 0n) return { ok: false, code: "faucet_off", message: "the credit faucet is off on this gateway", retryAt: null };
  if (input.lastClaimAt !== null && input.now - input.lastClaimAt < DAY_MS) return { ok: false, code: "faucet_wallet_limit", message: "this wallet claimed credits in the last 24 hours", retryAt: input.lastClaimAt + DAY_MS };
  if (input.availableMicro >= cfg.belowMicro) return { ok: false, code: "faucet_has_credits", message: `the faucet tops up wallets holding less than ${usdc(cfg.belowMicro)} USDC; this one holds ${usdc(input.availableMicro)}`, retryAt: null };
  if (input.networkClaims >= cfg.perIpPerDay) return { ok: false, code: "faucet_network_limit", message: `your network already claimed ${input.networkClaims} times in the last 24 hours`, retryAt: null };
  if (input.givenTodayMicro + cfg.amountMicro > cfg.dailyMicro) return { ok: false, code: "faucet_daily_budget", message: "today's faucet budget is spent; try again tomorrow", retryAt: null };
  return { ok: true, amountMicro: cfg.amountMicro };
}
