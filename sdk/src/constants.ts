import { PublicKey } from "@solana/web3.js";

/** Mainnet USDC (Circle). The devnet build uses CUSP's test mint (docs/spec.md section 3); nothing here runs on mainnet. */
export const MAINNET_USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export const USDC_DECIMALS = 6;
/** Prices are micro-USDC per this many tokens (docs/spec.md section 3). */
export const TOKENS_PER_PRICE_UNIT = 1_000_000n;
export const BPS = 10_000;

/** Receipt keys a v0 provider manifest may list. */
export const MAX_RECEIPT_SIGNERS = 8;

/** Domain of the v0 receipt (`receipt.ts`), kept for the Agent Registry mirror's delivery outcomes. */
export const RECEIPT_DOMAIN = "CUSP-RECEIPT";
/** Off-chain only: the gateway request signature (`signRequest`). */
export const REQUEST_DOMAIN = "CUSP-REQUEST";

/** Headers the gateway reads (docs/spec.md section 7). */
export const HEADERS = {
  /** Request signature by a channel's voucher signer, or a provider's receipt key (see `signRequest`). */
  auth: "x-cusp-auth",
  /** Session mode: the leg-1 channel that pays. */
  channel: "x-cusp-channel",
  /** Session mode: base64url JSON of the session key's cumulative voucher. */
  voucher: "x-cusp-voucher",
} as const;
