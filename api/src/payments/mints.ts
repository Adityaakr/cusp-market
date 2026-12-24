/**
 * The payment mints (docs/spec.md section 7): 1:1 USD stablecoins with 6 decimals. The ledger counts USD, so a
 * buyer may pay in any accepted mint and a provider may be paid in any of them.
 */

/** CUSP's devnet test USDC (docs/provider-journey.md): the primary mint unless LEG2_MINT says otherwise. */
export const CUSP_TEST_USDC = "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum";
/** Circle's official devnet USDC. */
export const CIRCLE_DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

export interface MintEnv {
  LEG2_MINT?: string;
  PAYMENT_MINTS?: string;
}

/** The primary mint: offered first to buyers and the default provider payout mint. */
export function primaryMint(env: MintEnv): string {
  return env.LEG2_MINT ?? CUSP_TEST_USDC;
}

/** Every accepted mint (PAYMENT_MINTS, comma-separated), the primary first. */
export function paymentMints(env: MintEnv): string[] {
  const listed = (env.PAYMENT_MINTS ?? "").split(",").map((m) => m.trim()).filter(Boolean);
  return [...new Set([primaryMint(env), ...listed])];
}

/** A short name for a mint, for people. */
export function mintName(mint: string): string {
  return mint === CUSP_TEST_USDC ? "CUSP test USDC" : mint === CIRCLE_DEVNET_USDC ? "Circle USDC" : mint;
}
