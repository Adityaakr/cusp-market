import type { PublicKey } from "@solana/web3.js";

import type { ScoreBreakdown } from "./score";

export type BlockState = "bidding" | "cleared" | "settled" | "cancelled";

/** Where a block is in its life, derived from its state and the chain clock. */
export type BlockPhase =
  | "commit" // sealed bids accepted
  | "reveal" // bids revealed
  | "clearing" // reveal over, waiting for anyone to clear
  | "delivery" // claims redeemable and resellable
  | "grace" // window over, final vouchers and miss reports still accepted
  | "settling" // grace over, waiting for anyone to settle
  | "settled"
  | "cancelled";

export interface ConfigView {
  address: PublicKey;
  admin: PublicKey;
  usdcMint: PublicKey;
  treasury: PublicKey;
  attestor: PublicKey;
  primaryFeeBps: number;
  resaleFeeBps: number;
  advanceBps: number;
  bondBps: number;
  penaltyBps: number;
  maxDevShareBps: number;
  minProviderBond: bigint;
  channelDisputeSecs: number;
  settleGraceSecs: number;
  clearGraceSecs: number;
  providers: bigint;
  blocks: bigint;
  models: bigint;
  feesCollected: bigint;
  devFeesPaid: bigint;
}

export interface ModelView {
  address: PublicKey;
  modelId: string;
  /** Hex sha256 of the reference weights spot checks compare against. */
  weightsHash: string;
  developer: PublicKey;
  devShareBps: number;
  registrar: PublicKey;
  blocks: number;
  tokensSold: bigint;
  tokensDelivered: bigint;
  devEarned: bigint;
  registeredAt: number;
}

export interface ProviderView {
  address: PublicKey;
  authority: PublicKey;
  receiptSigner: PublicKey;
  name: string;
  endpoint: string;
  bondVault: PublicKey;
  bondTotal: bigint;
  bondLocked: bigint;
  bondFree: bigint;
  bondSlashed: bigint;
  nextBlockId: bigint;
  blocksListed: number;
  blocksSettled: number;
  blocksSlashed: number;
  blocksCancelled: number;
  tokensSold: bigint;
  tokensDelivered: bigint;
  tokensMissed: bigint;
  tokensExpired: bigint;
  vouchersSettled: bigint;
  latencyMsSum: bigint;
  latencySamples: bigint;
  latencyMsMax: number;
  probesOk: bigint;
  probesTotal: bigint;
  spotChecksPassed: number;
  spotChecksFailed: number;
  /** On-chain score; `score` breaks it down. */
  scoreBps: number;
  score: ScoreBreakdown;
  registeredAt: number;
}

export interface BlockView {
  address: PublicKey;
  provider: PublicKey;
  providerAuthority: PublicKey;
  model: PublicKey;
  blockId: bigint;
  claimMint: PublicKey;
  escrow: PublicKey;
  quantity: bigint;
  reservePrice: bigint;
  minTpm: bigint;
  deliveryMonth: number;
  commitEnd: number;
  revealEnd: number;
  windowStart: number;
  windowEnd: number;
  state: BlockState;
  bidsCommitted: number;
  bidsRevealed: number;
  bidsSettled: number;
  clearingPrice: bigint;
  sold: bigint;
  proceeds: bigint;
  advancePaid: bigint;
  feePaid: bigint;
  escrowReleased: bigint;
  delivered: bigint;
  missed: bigint;
  expired: bigint;
  bondLocked: bigint;
  bondSlashed: bigint;
  refundPool: bigint;
  refundPart: bigint;
  penaltyPart: bigint;
  refundsPaid: bigint;
  resaleVolume: bigint;
  resaleUsdc: bigint;
  lastResalePrice: bigint;
  clearedAt: number;
  settledAt: number;
}

export interface BookEntryView {
  bidder: PublicKey;
  price: bigint;
  qty: bigint;
  alloc: bigint;
}

export interface BidView {
  address: PublicKey;
  block: PublicKey;
  bidder: PublicKey;
  commitment: string;
  deposit: bigint;
  price: bigint;
  qty: bigint;
  revealed: boolean;
  committedAt: number;
}

export interface ChannelView {
  address: PublicKey;
  block: PublicKey;
  owner: PublicKey;
  signer: PublicKey;
  vault: PublicKey;
  deposited: bigint;
  settled: bigint;
  missed: bigint;
  /** Deposited, not yet settled and not missed. */
  available: bigint;
  refundPaid: boolean;
  closeRequestedAt: number;
  openedAt: number;
}

export interface ListingView {
  address: PublicKey;
  block: PublicKey;
  seller: PublicKey;
  listingId: bigint;
  vault: PublicKey;
  price: bigint;
  remaining: bigint;
  sold: bigint;
  listedAt: number;
}

/** A sealed bid as the bidder must keep it until the reveal phase. Persist the salt: without it the bid cannot be
 * revealed and the deposit only comes back at settlement. */
export interface SealedBid {
  block: string;
  bidder: string;
  price: string;
  qty: string;
  deposit: string;
  /** Hex, 32 bytes. */
  salt: string;
  /** Hex sha256 commitment published on chain. */
  commitment: string;
}

/** One row of the CUSP Curve: prices from real prepaid trades for a model and delivery month. */
export interface CurveRow {
  model: PublicKey;
  modelId: string;
  deliveryMonth: number;
  blocks: number;
  /** Volume-weighted primary clearing price, micro-USDC per 1M tokens. */
  primaryPrice: bigint;
  primaryVolume: bigint;
  /** Volume-weighted resale price, or 0n when nothing resold. */
  resalePrice: bigint;
  resaleVolume: bigint;
  lastResalePrice: bigint;
}

export interface TxResult {
  signature: string;
}
