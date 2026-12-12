import { PublicKey } from "@solana/web3.js";

import idl from "./idl/cusp.json";

/** The CUSP program, as declared in `protocol/programs/cusp/src/lib.rs`. Local deployments only. */
export const CUSP_PROGRAM_ID = new PublicKey(idl.address);

/** Claim tokens have 6 decimals and one base unit is one inference token: one whole claim is 1M tokens. */
export const CLAIM_DECIMALS = 6;
export const USDC_DECIMALS = 6;
/** Prices are micro-USDC per this many inference tokens. */
export const TOKENS_PER_PRICE_UNIT = 1_000_000n;
export const BPS = 10_000;
export const MAX_BIDS = 32;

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

export const VOUCHER_DOMAIN = "CUSP-VOUCHER-V1";
export const BID_DOMAIN = "CUSP-BID-V1";
export const RECEIPT_DOMAIN = "CUSP-RECEIPT-V1";
export const REQUEST_DOMAIN = "CUSP-REQUEST-V1";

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
