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
  /** Governance key; a Squads multisig vault in production. */
  admin: PublicKey;
  /** Proposed admin waiting to accept; `PublicKey.default` when none. */
  pendingAdmin: PublicKey;
  /** Can start a pause (72 h, no extension); `PublicKey.default` once the emergency key removed it. */
  guardian: PublicKey;
  /** Can freeze everything for 72 h, lift a pause, and remove the guardian or the attestor. */
  emergency: PublicKey;
  usdcMint: PublicKey;
  treasury: PublicKey;
  /** The only owner treasury withdrawals can go to. */
  feeRecipient: PublicKey;
  attestor: PublicKey;
  /** A pause is in force right now (it lapses at `pauseExpiresAt` without a transaction). */
  paused: boolean;
  /** The stored pause flag; it stays set after the pause lapses, until someone unpauses. */
  pauseSet: boolean;
  pauseExpiresAt: number;
  /** An emergency freeze is in force right now: nothing moves, exits included. */
  frozen: boolean;
  frozenUntil: number;
  /** Seconds the protocol has been halted (paused or frozen) in all, up to the read. Block clocks stop by this. */
  haltedSecs: number;
  haltAccumSecs: number;
  haltStartedAt: number;
  minBidDeposit: bigint;
  /** Developer fees held in the treasury until claimed. */
  devOwed: bigint;
  primaryFeeBps: number;
  resaleFeeBps: number;
  advanceBps: number;
  bondBps: number;
  penaltyBps: number;
  maxDevShareBps: number;
  /** P-17: the bond covers the advance net of the fee plus this margin; a full default costs at least this much. */
  bondMarginBps: number;
  /** P-17: a block's `minTpm` over its window must cover this share of its quantity. */
  minTpmCoverageBps: number;
  /** P-17: availability a block starts with until the attestor records one; scales the expiry payout. */
  defaultAvailabilityBps: number;
  minProviderBond: bigint;
  channelDisputeSecs: number;
  settleGraceSecs: number;
  clearGraceSecs: number;
  /** Halts stop a block's clock by at most this much. */
  maxClockStopSecs: number;
  /** How long holders of expired claims can redeem the withheld escrow before `closeBlock` sweeps it. */
  expiryClaimSecs: number;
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
  /** The developer share is paid only once the admin has verified the developer route. */
  verified: boolean;
  /** Developer fees accrued and not yet claimed (`claimDevFees`). */
  devOwed: bigint;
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
  /** Keys whose serve receipts count for this provider: one per node, up to 8. */
  receiptSigners: PublicKey[];
  /** Key that signs the provider's statements. */
  statementSigner: PublicKey;
  /** Hex sha256 of the provider's off-chain manifest (endpoints and keys; see `ProviderManifest`). */
  manifestHash: string;
  name: string;
  bondVault: PublicKey;
  /** USDC in the vault: bond plus sale proceeds not yet withdrawn. */
  bondTotal: bigint;
  /** Lifetime proceeds credited to the vault. */
  earned: bigint;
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
  /** Protocol parameters this block was listed under; later config changes do not apply to it. */
  primaryFeeBps: number;
  resaleFeeBps: number;
  advanceBps: number;
  bondBps: number;
  penaltyBps: number;
  channelDisputeSecs: number;
  settleGraceSecs: number;
  clearGraceSecs: number;
  maxClockStopSecs: number;
  expiryClaimSecs: number;
  /** Protocol halt total when the block was listed: only halts after it stop this block's clock. */
  haltBase: number;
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
  /** Bond the provider could not lock at clearing. */
  bondShortfall: bigint;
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
  openChannels: number;
  openListings: number;
  refundChannels: number;
  refundsClaimed: number;
  /** Fees accrued in the escrow; `sweepFees` moves them to the treasury (`feesSwept`). */
  feesAccrued: bigint;
  devFeesAccrued: bigint;
  feesSwept: bigint;
  /** Fees or counters wait for `sweepFees`; `closeBlock` needs a sweep first. */
  needsSweep: boolean;
  /** Attested availability over the window, bps; scales what the provider gets for expired claims. */
  availabilityBps: number;
  availabilityAttested: boolean;
  /** Escrow withheld for holders of expired claims (`redeemExpired`). */
  expiryPool: bigint;
  expiryPaid: bigint;
  /** Expired claim tokens already redeemed. */
  expiryRedeemed: bigint;
  /** Managed-signer settlements waiting out their lock; the block cannot settle until they are finalized or cancelled. */
  pendingSettlements: number;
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
  /** Paid the bid's rent and gets it back when the bid settles. */
  rentPayer: PublicKey;
  commitment: string;
  deposit: bigint;
  price: bigint;
  qty: bigint;
  revealed: boolean;
  committedAt: number;
}

export type SignerMode = "selfCustody" | "managed";

/** How a channel's voucher key may settle. */
export interface SignerPolicy {
  /** `managed`: a service holds the key for the buyer, so each settlement waits `MANAGED_LOCK_SECS` and the guardian
   * can cancel it. */
  mode: SignerMode;
  /** Most tokens that may settle per hour; 0 = no cap. */
  maxSettlePerHour: bigint;
  /** Unix seconds; vouchers must expire no later than this. 0 = the key does not expire. */
  signerExpiresAt: number;
}

export interface ChannelView {
  address: PublicKey;
  block: PublicKey;
  owner: PublicKey;
  /** Paid the channel's rent and gets it back on close. */
  rentPayer: PublicKey;
  /** Voucher key; `PublicKey.default` when the owner revoked it. */
  signer: PublicKey;
  policy: SignerPolicy;
  vault: PublicKey;
  deposited: bigint;
  settled: bigint;
  missed: bigint;
  /** Managed: cumulative accepted and waiting out its lock (equals `settled` when nothing waits). */
  pendingCumulative: bigint;
  pendingSince: number;
  /** Deposited, not settled, not pending and not missed. */
  available: bigint;
  refundPaid: boolean;
  closeRequestedAt: number;
  openedAt: number;
}

export interface ListingView {
  address: PublicKey;
  block: PublicKey;
  seller: PublicKey;
  /** Paid the listing's rent and gets it back on cancel. */
  rentPayer: PublicKey;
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
