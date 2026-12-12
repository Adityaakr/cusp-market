import { PublicKey } from "@solana/web3.js";

import idl from "./idl/cusp.json";

/**
 * The program id declared in `protocol/programs/cusp/src/lib.rs`. Its keypair is committed for local runs, so a
 * production deployment uses a fresh id from the key ceremony (docs/mainnet-readiness.md), passed as `programId`.
 */
export const CUSP_PROGRAM_ID = new PublicKey(idl.address);

/** Mainnet USDC (Circle). */
export const MAINNET_USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export type ClusterName = "localnet" | "mainnet-beta";

export interface ClusterConfig {
  name: ClusterName;
  rpcUrl: string;
  /** The settlement mint; `null` on localnet, where the stack creates its own 6-decimal test USDC. */
  usdcMint: PublicKey | null;
}

/** Localnet is the default everywhere. Mainnet values are public constants; nothing here holds a key. */
export const CLUSTERS: Record<ClusterName, ClusterConfig> = {
  localnet: { name: "localnet", rpcUrl: "http://127.0.0.1:18899", usdcMint: null },
  "mainnet-beta": { name: "mainnet-beta", rpcUrl: "https://api.mainnet-beta.solana.com", usdcMint: MAINNET_USDC_MINT },
};

/** Resolve a cluster by name, with an optional RPC override (a private RPC provider on mainnet). */
export function clusterConfig(name: ClusterName = "localnet", rpcUrl?: string): ClusterConfig {
  const c = CLUSTERS[name];
  if (!c) throw new Error(`unknown cluster ${name}; expected ${Object.keys(CLUSTERS).join(" or ")}`);
  return { ...c, rpcUrl: rpcUrl ?? c.rpcUrl };
}

/** Claim tokens have 6 decimals and one base unit is one inference token: one whole claim is 1M tokens. */
export const CLAIM_DECIMALS = 6;
export const USDC_DECIMALS = 6;
/** Prices are micro-USDC per this many inference tokens. */
export const TOKENS_PER_PRICE_UNIT = 1_000_000n;
export const BPS = 10_000;
export const MAX_BIDS = 64;
/** Most vouchers one `settle_batch` takes (about 14 fit a 4 KB transaction, two a legacy 1,232-byte one). */
export const MAX_BATCH = 16;
/** Vouchers per `settle_batch` in a legacy transaction, which is what the client sends. */
export const LEGACY_BATCH = 2;
/** Receipt keys a provider can register (one per serving node, plus rotation). */
export const MAX_RECEIPT_SIGNERS = 8;
/** A pause lapses after this long unless the admin renews it. */
export const PAUSE_SECS = 72 * 3_600;
/** An emergency freeze lasts this long and cannot be renewed while it holds. */
export const FREEZE_SECS = 72 * 3_600;
/** A managed-signer settlement waits this long before escrow moves; the guardian can cancel it meanwhile. */
export const MANAGED_LOCK_SECS = 24 * 3_600;
/** The window of a channel's hourly settlement cap. */
export const RATE_WINDOW_SECS = 3_600;

export const SEEDS = {
  config: "config",
  treasury: "treasury",
  model: "model",
  provider: "provider",
  bond: "bond",
  block: "block",
  claim: "claim",
  escrow: "escrow",
  book: "book",
  bid: "bid",
  channel: "channel",
  channelVault: "channel_vault",
  listing: "listing",
  listingVault: "listing_vault",
} as const;

/** First two bytes of a voucher message: the Foundation payment-channels voucher, version 1 (50 bytes in all). */
export const VOUCHER_MAGIC = new Uint8Array([0x56, 0x01]);
export const VOUCHER_LEN = 50;
export const BID_DOMAIN = "CUSP-BID";
export const RECEIPT_DOMAIN = "CUSP-RECEIPT";
/** Off-chain only: the gateway request signature (`signRequest`). */
export const REQUEST_DOMAIN = "CUSP-REQUEST";

/** Headers the gateway reads and writes. */
export const HEADERS = {
  /**
   * Base58 owner of the channels a request may draw on. It names the account; it proves nothing on its own: every
   * request that spends must also carry `auth`, signed by the voucher signer of one of the owner's channels.
   */
  buyer: "x-cusp-buyer",
  /** Request signature by a channel's voucher signer (see `signRequest`). */
  auth: "x-cusp-auth",
  /** JSON array of signed vouchers for usage so far (see `Voucher`). */
  vouchers: "x-cusp-vouchers",
  /** Optional: pin the request to one channel. */
  channel: "x-cusp-channel",
  /** Response: base64 JSON of the provider-signed receipt. */
  receipt: "x-cusp-receipt",
  /** Response: the channel that paid. */
  paidChannel: "x-cusp-paid-channel",
  /** Response: cumulative tokens owed on that channel after this request. */
  owed: "x-cusp-owed",
} as const;
