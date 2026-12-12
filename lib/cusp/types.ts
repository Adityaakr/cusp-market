/**
 * CUSP data types and the client interface the app codes against.
 *
 * Two implementations: `lib/cusp/local.ts` (in memory, in the browser) and
 * `lib/cusp/chain.ts` (the CUSP program on a local validator through `@cusp/sdk`,
 * plus the CUSP gateway). `lib/cusp/index.ts` picks one with
 * NEXT_PUBLIC_CUSP_MODE=local|chain.
 *
 * Units, used everywhere:
 * - token quantities are whole inference tokens (a claim token with 6 decimals,
 *   so 1.000000 claim = 1M inference tokens);
 * - prices are USDC per 1M inference tokens;
 * - money is USDC as a decimal number rounded to 6 places (USDC has 6 decimals).
 */
import type { AgentRegistryReading } from "@cusp/sdk/agent-registry";

export type CuspMode = "local" | "chain";

/** Base58 Solana address. */
export type Address = string;

/** What the app needs from a connected wallet. */
export type CuspSigner = {
  publicKey: Address;
  /** Ed25519 signature over raw bytes. Wallets without message signing omit it. */
  signMessage?: (message: Uint8Array) => Promise<Uint8Array>;
  /** Transaction signing, from the wallet adapter. Chain mode needs it for every write. */
  wallet?: TxSigner;
};

/** The wallet-adapter signing pair, kept loose so either web3.js copy fits. */
export type TxSigner = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  signTransaction: (tx: any) => Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  signAllTransactions: (txs: any[]) => Promise<any[]>;
};

export type ProviderStatus = "active" | "unbonding" | "slashed";

export type SlashEvent = {
  blockId: string;
  at: number;
  undeliveredTokens: number;
  refund: number;
  penalty: number;
};

/** The public delivery record (CUSP Score) behind a provider. */
export type ProviderRecord = {
  /** Tokens delivered / tokens owed on settled and live blocks, 0..1. */
  deliveredShare: number;
  /** Share of health checks the endpoint answered, 0..1. */
  uptime: number;
  /** Median time to first token, ms. */
  latencyP50Ms: number;
  /** 95th percentile time to first token, ms. */
  latencyP95Ms: number;
  spotChecksRun: number;
  spotChecksPassed: number;
  /** When logging started. A record cannot be backdated. */
  loggingSince: number;
  slashEvents: SlashEvent[];
  /**
   * How much evidence sits behind the numbers above. Chain mode fills these from the program's counters, so a
   * provider with no probes, samples or owed tokens shows "no data yet" instead of a default. The local demo
   * leaves them out: its numbers are simulated.
   */
  probesRun?: number;
  latencySamples?: number;
  /** Tokens delivered plus tokens missed. */
  tokensOwed?: number;
  /** What the two latency numbers are: the demo simulates p50 and p95; the program stores a mean and a maximum. */
  latencyStat?: "p50-p95" | "mean-max";
};

export type Provider = {
  id: string;
  owner: Address;
  name: string;
  endpoint: string;
  models: string[];
  /** USDC posted as bond, total. */
  bond: number;
  /** USDC of the bond locked against live blocks. */
  bondLocked: number;
  /** True when the provider offers hardware attestation (TEE quotes). */
  attestation: boolean;
  status: ProviderStatus;
  registeredAt: number;
  record: ProviderRecord;
  /** The CUSP Score as the program computes it, 0-100; null while unrated. Absent in local mode. */
  score?: number | null;
  /** The provider's Solana Agent Registry (8004) record as the gateway read it; absent when it has none. */
  agentRegistry?: AgentRegistryReading;
};

export type BlockStatus =
  /** Sealed bids are being committed. */
  | "commit"
  /** Bidders reveal price and quantity. */
  | "reveal"
  /** Cleared; claims are live and redeemable until the window ends. */
  | "delivering"
  /** Window ended and settled (refunds and penalties paid). */
  | "settled"
  /** No bid at or above the reserve. */
  | "unsold";

/** One block of inference: one SPL claim token series. */
export type Block = {
  id: string;
  providerId: string;
  /** Claim token symbol, e.g. cL70-DEC26-5. */
  mint: string;
  /** Claim token mint address (chain mode). */
  mintAddress?: string;
  model: string;
  /** Tokens offered. */
  quantity: number;
  /** Delivery month, "YYYY-MM". */
  deliveryMonth: string;
  /** Minimum throughput the provider commits to, tokens per minute. */
  minTpm: number;
  /** Lowest clearing price the provider accepts, USDC per 1M. */
  reservePrice: number;
  /** Provider's own spot price for the model, USDC per 1M (for the discount). Null when unknown (chain mode). */
  spotPrice: number | null;
  /** Bond share of proceeds, e.g. 0.2. */
  bondShare: number;
  status: BlockStatus;
  createdAt: number;
  commitEndsAt: number;
  revealEndsAt: number;
  /** Claims redeem between these times (the delivery month). */
  windowStartsAt: number;
  windowEndsAt: number;
  /** Set when cleared. */
  clearingPrice: number | null;
  /** Tokens sold at clearing. */
  sold: number;
  /** Tokens delivered so far (receipts claimed). */
  delivered: number;
  /** Number of sealed bids committed. */
  bidCount: number;
  /** Money flows, filled in as the block moves. */
  ledger: BlockLedger;
};

export type BlockLedger = {
  proceeds: number;
  advancePaid: number;
  escrowHeld: number;
  escrowReleased: number;
  feesPaid: number;
  bondLocked: number;
  refunded: number;
  penaltyPaid: number;
};

/** `expired`: never revealed; the deposit is returned and the bid is ignored. */
export type BidStatus = "committed" | "revealed" | "won" | "partial" | "lost" | "expired";

export type Bid = {
  id: string;
  blockId: string;
  bidder: Address;
  /** sha256("CUSP-BID-V1" | block | bidder | price u64 | qty u64 | salt), hex: the program's layout. */
  commitment: string;
  /** USDC locked with the commitment. Masks the bid; must cover price x quantity. */
  deposit: number;
  committedAt: number;
  /** Wallet signature over the commitment, base58, when the wallet can sign. */
  signature?: string;
  /** The salt behind the commitment, returned to the bidder only (keep it to reveal). */
  salt?: string;
  revealed?: { price: number; quantity: number };
  status: BidStatus;
  /** Tokens won at clearing. */
  filled: number;
  /** USDC paid at clearing. */
  paid: number;
  /** USDC returned (deposit minus payment). */
  refunded: number;
};

export type Holding = {
  blockId: string;
  owner: Address;
  /** Free claim tokens (not locked in a channel or an ask). */
  amount: number;
  /** Tokens locked in open payment channels. */
  inChannels: number;
  /** Tokens listed for resale. */
  listed: number;
  /** Average USDC cost per 1M of what the holder paid. */
  costBasis: number;
};

export type Ask = {
  id: string;
  blockId: string;
  seller: Address;
  quantity: number;
  /** USDC per 1M. */
  price: number;
  createdAt: number;
};

export type Fill = {
  id: string;
  blockId: string;
  askId: string;
  seller: Address;
  buyer: Address;
  quantity: number;
  price: number;
  fee: number;
  at: number;
};

/** `closing`: close requested; unspent claims return after the dispute period. */
export type ChannelStatus = "open" | "closing" | "closed";

export type Channel = {
  id: string;
  owner: Address;
  blockId: string;
  /** Claim tokens locked in the channel. */
  deposit: number;
  /** Tokens spent by signed vouchers. */
  spent: number;
  /** Highest voucher nonce seen. */
  nonce: number;
  /** Ed25519 session key that signs vouchers, base58. */
  sessionKey: Address;
  openedAt: number;
  closedAt?: number;
  /** When a `closing` channel can be closed. */
  closableAt?: number;
  status: ChannelStatus;
};

export type VerificationResult = {
  /** Was this request sampled for a spot check against reference outputs? */
  spotChecked: boolean;
  /** Spot check verdict when sampled. */
  spotCheckPassed: boolean | null;
  /** True when the provider returned a hardware attestation quote. */
  attested: boolean;
  /** Digest of the reference weights the provider registered for the model. */
  modelDigest: string;
};

/** A delivery receipt: one redeemed request, signed by voucher and gateway. */
export type Receipt = {
  id: string;
  channelId: string;
  blockId: string;
  providerId: string;
  owner: Address;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  /** Voucher nonce and the cumulative tokens it authorises. */
  nonce: number;
  cumulative: number;
  /** Buyer session key signature over the voucher, base58. */
  voucherSignature: string;
  /** Gateway signature over the receipt, base58, and its key. */
  gatewaySignature: string;
  gatewayKey: Address;
  verification: VerificationResult;
  /** USDC released from escrow to the provider by this receipt. */
  released: number;
  at: number;
};

export type CurvePoint = {
  model: string;
  deliveryMonth: string;
  /** Volume-weighted clearing price, USDC per 1M. */
  clearing: number | null;
  /** Last resale price, USDC per 1M. */
  resale: number | null;
  /** Average provider spot price at listing, USDC per 1M. */
  spot: number | null;
  volume: number;
};

export type ActivityKind =
  | "register"
  | "list"
  | "commit"
  | "reveal"
  | "clear"
  | "redeem"
  | "ask"
  | "fill"
  | "channel-open"
  | "channel-close"
  | "settle"
  | "slash"
  | "faucet";

export type Activity = {
  id: string;
  kind: ActivityKind;
  at: number;
  text: string;
  /** Transaction signature, in chain mode. */
  signature?: string;
  blockId?: string;
  actor?: Address;
  amount?: number;
};

export type MarketStats = {
  openAuctions: number;
  liveBlocks: number;
  /** Total primary sale proceeds, USDC. */
  primaryVolume: number;
  resaleVolume: number;
  tokensSold: number;
  tokensDelivered: number;
  escrowHeld: number;
  bondsPosted: number;
  feesCollected: number;
  /** Average discount of clearing price to provider spot, 0..1. Null when spot prices are unknown. */
  avgDiscount: number | null;
};

export type ModelUsage = {
  model: string;
  /** Who publishes the open weights. */
  developer: string;
  tokensRedeemed: number;
  tokensSold: number;
  requests: number;
  providers: number;
  /** Chain mode: the developer's payout route and what it has earned. */
  developerAddress?: Address;
  devShareBps?: number;
  devEarned?: number;
};

/** A finished write. `signature` is the transaction signature in chain mode. */
export type TxResult<T> = { value: T; signature: string };

export type RegisterProviderInput = {
  name: string;
  endpoint: string;
  models: string[];
  bond: number;
  attestation: boolean;
};

export type ListBlockInput = {
  providerId: string;
  model: string;
  quantity: number;
  deliveryMonth: string;
  minTpm: number;
  reservePrice: number;
  spotPrice: number;
  bondShare: number;
};

export type CommitBidInput = {
  blockId: string;
  /** The bid behind the commitment. Local mode checks the commitment against them; chain mode seals them itself. */
  price: number;
  quantity: number;
  /** 32 bytes, hex. */
  salt: string;
  commitment: string;
  deposit: number;
  signature?: string;
};

export type RevealBidInput = {
  bidId: string;
  price: number;
  quantity: number;
  salt: string;
};

export type RedeemInput = {
  channelId: string;
  prompt: string;
  maxTokens: number;
};

export type RedeemResult = {
  output: string;
  receipt: Receipt;
  /** True when the gateway forwarded to a real upstream model. */
  upstream: boolean;
};

/** One check on a served response, as the gateway session ran it. */
export type ReceiptCheck = { label: string; ok: boolean | null; detail: string };

export interface CuspClient {
  readonly mode: CuspMode;
  /** Human label for where data comes from. */
  readonly network: string;
  /** Whether requestUsdc works here: the in-memory market and the local stack's faucet. */
  readonly hasFaucet: boolean;

  /** The market clock in ms: the chain clock in chain mode, the demo clock in local mode. */
  now(): number;

  /** Called after any state change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;

  // Reads
  getMarketStats(): Promise<MarketStats>;
  listProviders(): Promise<Provider[]>;
  getProvider(id: string): Promise<Provider | null>;
  getProviderByOwner(owner: Address): Promise<Provider | null>;
  listBlocks(filter?: { status?: BlockStatus[]; providerId?: string }): Promise<Block[]>;
  getBlock(id: string): Promise<Block | null>;
  getCurve(): Promise<CurvePoint[]>;
  listAsks(blockId?: string): Promise<Ask[]>;
  listFills(blockId?: string): Promise<Fill[]>;
  getUsdcBalance(owner: Address): Promise<number>;
  listHoldings(owner: Address): Promise<Holding[]>;
  listBids(filter: { owner?: Address; blockId?: string }): Promise<Bid[]>;
  listChannels(owner: Address): Promise<Channel[]>;
  listReceipts(filter: { owner?: Address; providerId?: string; limit?: number }): Promise<Receipt[]>;
  listModelUsage(): Promise<ModelUsage[]>;
  listActivity(limit?: number): Promise<Activity[]>;

  // Provider
  registerProvider(signer: CuspSigner, input: RegisterProviderInput): Promise<TxResult<Provider>>;
  addBond(signer: CuspSigner, providerId: string, amount: number): Promise<TxResult<Provider>>;
  listBlock(signer: CuspSigner, input: ListBlockInput): Promise<TxResult<Block>>;

  // Sealed uniform-price auction
  commitBid(signer: CuspSigner, input: CommitBidInput): Promise<TxResult<Bid>>;
  revealBid(signer: CuspSigner, input: RevealBidInput): Promise<TxResult<Bid>>;
  /** Permissionless crank: moves an auction to its next phase once its deadline passes. */
  crankAuction(blockId: string): Promise<TxResult<Block>>;

  // Resale board
  placeAsk(signer: CuspSigner, input: { blockId: string; quantity: number; price: number }): Promise<TxResult<Ask>>;
  cancelAsk(signer: CuspSigner, askId: string): Promise<TxResult<null>>;
  fillAsk(signer: CuspSigner, input: { askId: string; quantity: number }): Promise<TxResult<Fill>>;

  // Payment channels and redemption
  openChannel(
    signer: CuspSigner,
    input: { blockId: string; quantity: number; sessionKey: Address; authSignature?: string },
  ): Promise<TxResult<Channel>>;
  closeChannel(signer: CuspSigner, channelId: string): Promise<TxResult<Channel>>;
  /** Records a gateway receipt: burns the claims it spent and releases escrow. */
  submitReceipt(receipt: Receipt): Promise<TxResult<Receipt>>;

  // Settlement
  /** Permissionless: settle a block whose delivery window has ended. */
  settleBlock(blockId: string): Promise<TxResult<Block>>;

  // Local faucet
  /** USDC (and, on chain, SOL for fees) from the local faucet, where one exists (see hasFaucet). */
  requestUsdc(owner: Address, amount: number): Promise<TxResult<number>>;
  /** Funds a wallet this market has never seen, once. Returns the new USDC balance, or null if not granted. */
  welcome(owner: Address): Promise<number | null>;
}
