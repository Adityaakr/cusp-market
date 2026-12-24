/**
 * CUSP program v2 constants (docs/spec.md sections 3 and 8, docs/protocol.md). Devnet only.
 */
import { PublicKey } from "@solana/web3.js";

/** Program v2 on devnet (and in local tests). */
export const CUSP_V2_PROGRAM_ID = new PublicKey("84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE");
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEVNET_RPC = "https://api.devnet.solana.com";
/** Circle's devnet USDC: the default settlement mint, and what mainnet uses (Circle's mainnet USDC). */
export const CIRCLE_DEVNET_USDC_MINT = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
/**
 * CUSP's devnet test USDC (6 decimals, minted by the CUSP owner key), the mint the devnet deployment settles in, so
 * providers and tests can stake without a captcha faucet. API leg 2 uses the same mint on devnet.
 */
export const DEVNET_TEST_USDC_MINT = new PublicKey("2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum");
export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export const USDC = 1_000_000n;
export const DAY = 86_400;
export const HOUR = 3_600;

/** Devnet parameters for `init_config`. */
export const DEVNET_PARAMS = {
  feeBps: 200,
  devShareBps: 100,
  maxRoyaltyBps: 1_000,
  minStake: 10n * USDC,
  unbondingSecs: 7 * DAY,
  claimWindowSecs: 7 * DAY,
  unclaimedSweepSecs: 30 * DAY,
} as const;

export const SEEDS = {
  config: "config",
  pool: "pool",
  poolUsdc: "pool_usdc",
  model: "model",
  devVault: "devvault",
  devVaultUsdc: "devvault_usdc",
  provider: "provider",
  stake: "stake",
  stakeMint: "stake_mint",
  receiptKey: "rkey",
  offer: "offer",
  anchor: "anchor",
  stats: "stats",
} as const;

/** Offer flags. */
export const OFFER_TOOLS = 1 << 0;
export const OFFER_JSON = 1 << 1;
export const OFFER_REASONING = 1 << 2;
export const OFFER_STREAMING = 1 << 3;

/** Licence classes of a model entry. */
export const LICENCE = { unknown: 0, permissive: 1, openRestricted: 2, nonCommercial: 3 } as const;

export const MAX_RECEIPT_KEYS = 8;

export type ProviderStatus = "registered" | "probation" | "active" | "suspended" | "exiting";
export type ClaimState = "unclaimed" | "pending" | "challenged" | "claimed";
export type AnchorKind = "receipts" | "usage" | "score";
export const ANCHOR_KIND_SEED: Record<AnchorKind, number> = { receipts: 0, usage: 1, score: 2 };
export type Role = "operator" | "attestor" | "claimVerifier" | "pauser";
