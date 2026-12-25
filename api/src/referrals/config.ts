/**
 * What referrals pay, in one place. The app shows these numbers from GET /v1/referrals/program, so a change here is a
 * change on every page.
 *
 * The economics, per 100 USDC an invited provider earns from independent buyers: the buyer pays 103 (2 to CUSP, 1 to
 * the model's developer). Of CUSP's 2, the referrer gets 1.00 and, in its first 30 days, the invited provider 0.50, so
 * CUSP keeps at least 0.50. Someone who is buyer, provider and referrer at once pays 3 to get at most 1.50 back.
 */
export interface RewardConfig {
  /** Tokens the invited provider serves to independent buyers, each checked by the verifier, before the share starts. */
  thresholdTokens: number;
  /** The referrer's share of what the invited provider earns, in basis points, from then on. */
  shareBps: number;
  shareDays: number;
  /** The invited provider's own perk: this much of its earnings back out of CUSP's fee after it passes probation. */
  rebateBps: number;
  rebateDays: number;
  /** The most one referrer is paid in any `capDays` days. Anything above waits. */
  capMicro: bigint;
  capDays: number;
  /** A smaller amount waits until it has grown to this. */
  minPayoutMicro: bigint;
  /** Whole UTC days between serving and payment: the verifier may re-score a day's answers only once that day is over. */
  reviewDays: number;
  /** When the verifier flags the provider, work from this many days before is taken back too. */
  flagLookbackDays: number;
}

export const REWARDS: RewardConfig = {
  thresholdTokens: 1_000_000,
  shareBps: 100,
  shareDays: 180,
  rebateBps: 50,
  rebateDays: 30,
  capMicro: 1_000_000_000n,
  capDays: 30,
  minPayoutMicro: 10_000n,
  reviewDays: 1,
  flagLookbackDays: 7,
};
