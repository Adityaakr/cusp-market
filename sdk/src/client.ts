import { AnchorProvider, Program, utils as anchorUtils } from "@anchor-lang/core";
import BN from "bn.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Commitment,
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
  type VersionedTransactionResponse,
} from "@solana/web3.js";

import { BPF_LOADER_UPGRADEABLE_PROGRAM_ID, CUSP_PROGRAM_ID, LEGACY_BATCH, MAX_RECEIPT_SIGNERS } from "./constants";
import { bidCommitment, bytesToHex, hexToBytes, modelHash, randomSalt, voucherExpiry, voucherMessage, type Voucher } from "./crypto";
import { blockClock, haltedSecs, isFrozen, isPaused } from "./halts";
import idlJson from "./idl/cusp.json";
import type { Cusp } from "./idl/cusp";
import { type AccountSource, type IndexedNamespace, type MemcmpFilter } from "./indexer";
import { CuspPdas } from "./pda";
import { DEFAULT_WINDOW_SECS, REAL_MONEY_FLOORS } from "./safety";
import { scoreBreakdown } from "./score";
import type {
  BidView,
  BlockPhase,
  BlockState,
  BlockView,
  BookEntryView,
  ChannelView,
  ConfigView,
  CurveRow,
  ListingView,
  ModelView,
  ProviderView,
  SealedBid,
  SignerPolicy,
  TxResult,
} from "./types";
import { TOKENS_PER_PRICE_UNIT } from "./constants";

/** Anything that can sign transactions: a wallet adapter in the browser, or `keypairWallet` in Node. */
export interface CuspWallet {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

export function keypairWallet(kp: Keypair): CuspWallet {
  const signOne = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if (tx instanceof VersionedTransaction) tx.sign([kp]);
    else tx.partialSign(kp);
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    signTransaction: async (tx) => signOne(tx),
    signAllTransactions: async (txs) => txs.map(signOne),
  };
}

const readOnlyWallet: CuspWallet = {
  publicKey: PublicKey.default,
  signTransaction: () => Promise.reject(new Error("CuspClient was created without a wallet")),
  signAllTransactions: () => Promise.reject(new Error("CuspClient was created without a wallet")),
};

/** A failed transaction, with the program error name when there is one. */
export class CuspTxError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly logs: string[],
  ) {
    super(message);
    this.name = "CuspTxError";
  }
}

function errorCode(logs: string[]): string | null {
  for (const l of logs) {
    const m = /Error Code: (\w+)/.exec(l);
    if (m) return m[1];
  }
  return null;
}

/** Economic and timing parameters. Roles are not here: each has its own setter (`setRole`). */
export interface ConfigParamsInput {
  primaryFeeBps: number;
  resaleFeeBps: number;
  advanceBps: number;
  bondBps: number;
  penaltyBps: number;
  maxDevShareBps: number;
  /** P-17: `bond + fee >= advance + margin` and `penalty + fee >= margin`, so a full default costs the margin. */
  bondMarginBps: number;
  /** P-17: `minTpm x window minutes x 10,000 >= quantity x coverage`. */
  minTpmCoverageBps: number;
  /** P-17: availability a block starts with until attested; scales what a provider gets for expired claims. */
  defaultAvailabilityBps: number;
  minProviderBond: bigint;
  minBidDeposit: bigint;
  channelDisputeSecs: number;
  settleGraceSecs: number;
  clearGraceSecs: number;
  /** Halts stop a block's clock by at most this much. */
  maxClockStopSecs: number;
  /** Holders of expired claims can redeem the withheld escrow for this long after settlement. */
  expiryClaimSecs: number;
}

/** The keys that hold protocol roles. In production each is a separate key; the admin is a Squads vault. */
export interface ProtocolRoles {
  guardian: PublicKey;
  attestor: PublicKey;
  feeRecipient: PublicKey;
  /** Freezes in an emergency, lifts a pause, removes the guardian or the attestor. */
  emergency: PublicKey;
}

export type RoleName = "guardian" | "attestor" | "feeRecipient" | "emergency";

/**
 * Default parameters: 5% primary fee, 1% resale fee, 30% advance, 50% penalty, and the P-17 shape of decision K8's
 * recommended option: a 35% bond (the advance net of the fee plus a 10-point margin) and a throughput floor covering
 * 1.5x the quantity. The program enforces the relations; the numbers are provisional until K8 is decided.
 * Windows, the minimum bond and the minimum bid deposit meet the real-money floors (`REAL_MONEY_FLOORS`, ARC O-2):
 * 72 h dispute and grace windows, a 1,000 USDC minimum bond and a 5 USDC minimum bid deposit. Local runs that
 * compress a month into minutes override them explicitly.
 */
export function defaultConfigParams(overrides: Partial<ConfigParamsInput> = {}): ConfigParamsInput {
  return {
    primaryFeeBps: 500,
    resaleFeeBps: 100,
    advanceBps: 3_000,
    bondBps: 3_500,
    penaltyBps: 5_000,
    maxDevShareBps: 5_000,
    bondMarginBps: 1_000,
    minTpmCoverageBps: 15_000,
    defaultAvailabilityBps: 10_000,
    minProviderBond: REAL_MONEY_FLOORS.minProviderBond,
    minBidDeposit: REAL_MONEY_FLOORS.minBidDeposit,
    channelDisputeSecs: DEFAULT_WINDOW_SECS,
    settleGraceSecs: DEFAULT_WINDOW_SECS,
    clearGraceSecs: DEFAULT_WINDOW_SECS,
    maxClockStopSecs: 7 * 86_400,
    expiryClaimSecs: 30 * 86_400,
    ...overrides,
  };
}

/** A self-custody voucher key with no cap and no expiry. */
export const OPEN_SIGNER_POLICY: SignerPolicy = { mode: "selfCustody", maxSettlePerHour: 0n, signerExpiresAt: 0 };

/** The smallest `minTpm` that covers `quantity` over the window at the protocol's coverage. */
export function minTpmFor(quantity: bigint, windowSecs: number, coverageBps: number): bigint {
  const minutes = BigInt(Math.floor(windowSecs / 60));
  if (minutes === 0n) throw new Error("window shorter than a minute");
  const need = quantity * BigInt(coverageBps);
  const per = minutes * 10_000n;
  return (need + per - 1n) / per;
}

export interface ListBlockInput {
  /** Registered model id, or the model account. */
  model: string | PublicKey;
  /** Inference tokens offered. */
  quantity: bigint;
  /** Micro-USDC per 1M tokens; bids below are rejected. */
  reservePrice: bigint;
  /** Guaranteed throughput, tokens per minute. */
  minTpm: bigint;
  /** YYYYMM. */
  deliveryMonth: number;
  commitEnd: number;
  revealEnd: number;
  windowStart: number;
  windowEnd: number;
}

export interface AttestationInputView {
  provider: PublicKey;
  latencyMsSum: bigint;
  latencySamples: number;
  latencyMsMax: number;
  probesOk: number;
  probesTotal: number;
  spotPassed: number;
  spotFailed: number;
  /** 32 bytes, hex: hash of the raw measurement log. */
  evidence: string;
}

/**
 * The stable surface the CUSP app and services build on. Amounts are bigint base units (micro-USDC, inference
 * tokens); prices are micro-USDC per 1M tokens; times are unix seconds on the chain clock.
 */
export interface CuspClient {
  readonly programId: PublicKey;
  readonly connection: Connection;
  /** The signing wallet; `PublicKey.default` for a read-only client. */
  readonly walletKey: PublicKey;
  readonly pdas: CuspPdas;

  // Reads.
  chainTime(): Promise<number>;
  getConfig(): Promise<ConfigView>;
  getModel(modelIdOrAddress: string | PublicKey): Promise<ModelView | null>;
  listModels(): Promise<ModelView[]>;
  getProvider(authorityOrAddress: PublicKey): Promise<ProviderView | null>;
  listProviders(): Promise<ProviderView[]>;
  getBlock(block: PublicKey): Promise<BlockView | null>;
  listBlocks(filter?: { provider?: PublicKey; model?: PublicKey; state?: BlockState }): Promise<BlockView[]>;
  blockPhase(block: BlockView, now?: number): Promise<BlockPhase>;
  /** The block's clock: chain time less protocol halts since listing, capped at the block's `maxClockStopSecs`. */
  blockTime(b: Pick<BlockView, "haltBase" | "maxClockStopSecs">, now?: number): Promise<number>;
  /** The CUSP events a confirmed transaction emitted (read from its event self-CPIs). */
  eventsOf(signature: string): Promise<CuspEvent[]>;
  /** Decode the CUSP events in a transaction already fetched with `getTransaction(s)`. */
  decodeEvents(tx: VersionedTransactionResponse): CuspEvent[];
  getBook(block: PublicKey): Promise<BookEntryView[]>;
  getBid(block: PublicKey, bidder: PublicKey): Promise<BidView | null>;
  getChannel(block: PublicKey, owner: PublicKey): Promise<ChannelView | null>;
  getChannelAt(channel: PublicKey): Promise<ChannelView | null>;
  listChannels(filter?: { owner?: PublicKey; block?: PublicKey; signer?: PublicKey }): Promise<ChannelView[]>;
  getListing(listing: PublicKey): Promise<ListingView | null>;
  listListings(filter?: { block?: PublicKey; seller?: PublicKey }): Promise<ListingView[]>;
  getCurve(): Promise<CurveRow[]>;
  usdcBalance(owner: PublicKey): Promise<bigint>;
  claimBalance(owner: PublicKey, block: PublicKey): Promise<bigint>;

  /** The program's upgrade authority, read from its ProgramData account; `null` when the program is immutable. */
  programUpgradeAuthority(): Promise<PublicKey | null>;

  // Governance and the verification service.
  /** Signed by the program's upgrade authority. `admin` may be another key, such as a Squads vault. */
  initConfig(input: { usdcMint: PublicKey; admin: PublicKey; roles: ProtocolRoles; params: ConfigParamsInput }): Promise<TxResult>;
  /** Admin: economic and timing parameters only; roles change one at a time with `setRole`. */
  updateConfig(params: ConfigParamsInput): Promise<TxResult>;
  /** Admin: give a role to a key. */
  setRole(role: RoleName, key: PublicKey): Promise<TxResult>;
  /** Step one of an admin handover; `PublicKey.default` cancels a pending one. */
  proposeAdmin(newAdmin: PublicKey): Promise<TxResult>;
  /** Step two, signed by the proposed admin. */
  acceptAdmin(): Promise<TxResult>;
  /** The guardian starts a 72 h pause it cannot extend; the admin can pause or renew. The admin or the emergency key
   * lifts it. While paused, channels with a close pending still settle, and block clocks stop. */
  setPaused(paused: boolean): Promise<TxResult>;
  /** Emergency key: halt everything, exits included, for 72 h. No renewal while it holds. */
  freeze(): Promise<TxResult>;
  /** Emergency key or admin: lift a freeze early. */
  unfreeze(): Promise<TxResult>;
  /** Emergency key: remove the guardian or the attestor (the admin appoints a replacement with `setRole`). */
  removeRole(role: "guardian" | "attestor"): Promise<TxResult>;
  /** Pays protocol fees to the configured fee recipient; developer fees still owed cannot be withdrawn. */
  withdrawTreasury(amount: bigint): Promise<TxResult>;
  /** Admin: confirm (or revoke) a model's developer route, which turns its developer share on or off. */
  verifyModel(modelIdOrAddress: string | PublicKey, verified: boolean): Promise<TxResult>;
  /** Anyone: pay a model's accrued developer fees to its developer. */
  claimDevFees(modelIdOrAddress: string | PublicKey): Promise<TxResult>;
  reportMiss(input: { block: PublicKey; channel: PublicKey; tokens: bigint; evidence: string }): Promise<TxResult>;
  attestProvider(input: AttestationInputView): Promise<TxResult>;
  /** Attestor: the provider's availability over the block's window, bps. Scales the expiry payout (P-17). */
  attestAvailability(input: { block: PublicKey; availabilityBps: number; evidence: string }): Promise<TxResult>;

  // Models: open registration with a developer funding route.
  registerModel(input: { modelId: string; weightsHash: string; developer: PublicKey; devShareBps: number }): Promise<TxResult & { model: PublicKey }>;
  updateModel(input: { modelId: string; newDeveloper: PublicKey; devShareBps: number }): Promise<TxResult>;

  // Providers.
  /** `manifestHash` is `manifestHash(manifest)` of the provider's off-chain manifest (endpoints live there). */
  registerProvider(input: { name: string; manifestHash: Uint8Array; receiptSigners: PublicKey[]; statementSigner?: PublicKey; bond: bigint }): Promise<TxResult & { provider: PublicKey }>;
  topUpBond(amount: bigint): Promise<TxResult>;
  withdrawBond(amount: bigint): Promise<TxResult>;
  updateProvider(input: { name?: string; manifestHash?: Uint8Array; receiptSigners?: PublicKey[]; statementSigner?: PublicKey }): Promise<TxResult>;

  // Primary sale.
  listBlock(input: ListBlockInput): Promise<TxResult & { block: PublicKey; blockId: bigint; claimMint: PublicKey }>;
  /** `deposit` defaults to the bid's value or the protocol's minimum deposit, whichever is larger. Creates the
   * bidder's claim account too. `bidder` defaults to this wallet; when it is another key (an app sponsoring its
   * user's rent), pass its keypair in `signers`. */
  commitBid(input: { block: PublicKey; price: bigint; qty: bigint; deposit?: bigint; bidder?: Keypair }): Promise<TxResult & { sealed: SealedBid }>;
  revealBid(sealed: SealedBid): Promise<TxResult>;
  clearAuction(block: PublicKey): Promise<TxResult>;
  settleBid(block: PublicKey, bidder: PublicKey): Promise<TxResult>;
  cancelBlock(block: PublicKey): Promise<TxResult>;

  // Redemption through payment channels.
  /** `policy` defaults to self-custody with no limits. `owner` defaults to this wallet; another owner (an app
   * sponsoring its user's rent) signs too. */
  openChannel(input: { block: PublicKey; amount: bigint; signer: PublicKey; policy?: SignerPolicy; owner?: Keypair }): Promise<TxResult & { channel: PublicKey }>;
  fundChannel(input: { block: PublicKey; amount: bigint }): Promise<TxResult>;
  /** Settle buyer-signed vouchers on chain, one `settle_channel` each, two per transaction. Anyone can relay them. */
  settleVouchers(vouchers: Voucher[]): Promise<TxResult[]>;
  /** Settle vouchers with `settle_batch`: grouped by block, `LEGACY_BATCH` per legacy transaction. Entries that can
   * no longer settle are skipped on chain (`VoucherSkipped`) instead of failing the batch. */
  settleBatch(vouchers: Voucher[]): Promise<TxResult[]>;
  /** Owner: replace the voucher key and its policy, effective at once. */
  setSigner(input: { block: PublicKey; signer: PublicKey; policy?: SignerPolicy }): Promise<TxResult>;
  /** Owner: revoke the voucher key at once; nothing settles until a new one is set. */
  revokeSigner(block: PublicKey): Promise<TxResult>;
  /** Anyone: apply a managed settlement once its 24 h lock is over. */
  finalizeSettlement(block: PublicKey, owner: PublicKey): Promise<TxResult>;
  /** Guardian or admin: cancel a managed settlement during its lock. */
  cancelSettlement(block: PublicKey, owner: PublicKey): Promise<TxResult>;
  requestCloseChannel(block: PublicKey): Promise<TxResult>;
  /** Close your channel; once the block is settled anyone may close any channel (`owner`), returning its rent. */
  closeChannel(block: PublicKey, owner?: PublicKey): Promise<TxResult>;
  /** Pay a channel's missed-delivery refund to its owner (default: this wallet). Anyone can crank it. */
  claimRefund(block: PublicKey, owner?: PublicKey): Promise<TxResult>;

  // Resale board.
  listResale(input: { block: PublicKey; qty: bigint; price: bigint; listingId?: bigint }): Promise<TxResult & { listing: PublicKey; listingId: bigint }>;
  buyResale(input: { listing: PublicKey; qty: bigint; maxPrice: bigint }): Promise<TxResult>;
  cancelResale(listing: PublicKey): Promise<TxResult>;

  // Window-end settlement.
  settleBlock(block: PublicKey): Promise<TxResult>;
  /** Anyone: move a block's accrued fees to the treasury and its counters to the model and config. */
  sweepFees(block: PublicKey): Promise<TxResult>;
  /** Holder: burn expired claims for a pro-rata share of the escrow withheld for them (P-17). */
  redeemExpired(block: PublicKey, tokens: bigint): Promise<TxResult>;
  /** Close a finished block once nothing depends on it; sweeps first when needed. Rent goes to the provider, dust and
   * expiry escrow unclaimed after its window to the treasury. */
  closeBlock(block: PublicKey): Promise<TxResult>;
}

export interface CuspClientOptions {
  connection: Connection;
  wallet?: CuspWallet;
  programId?: PublicKey;
  commitment?: Commitment;
  /**
   * Where list calls read program accounts. Default: RPC getProgramAccounts. Pass `indexerAccounts(url, ...)` from
   * `@cusp/sdk` to read the indexer instead (see src/indexer.ts).
   */
  accounts?: AccountSource;
}

const bn = (n: bigint | number) => new BN(n.toString());
const big = (b: { toString(): string }) => BigInt(b.toString());
const num = (b: { toString(): string }) => Number(b.toString());

function stateName(s: Record<string, unknown>): BlockState {
  return Object.keys(s)[0] as BlockState;
}

function hex32(h: string): number[] {
  const b = hexToBytes(h.startsWith("0x") ? h.slice(2) : h);
  if (b.length !== 32) throw new Error("expected 32 bytes of hex");
  return Array.from(b);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

export function createCuspClient(opts: CuspClientOptions): CuspClient {
  return new AnchorCuspClient(opts);
}

class AnchorCuspClient implements CuspClient {
  readonly programId: PublicKey;
  readonly connection: Connection;
  readonly walletKey: PublicKey;
  readonly pdas: CuspPdas;
  private readonly program: Program<Cusp>;
  private readonly wallet: CuspWallet;
  private readonly commitment: Commitment;
  private configCache: ConfigView | null = null;
  private readonly accounts?: AccountSource;

  constructor(opts: CuspClientOptions) {
    this.accounts = opts.accounts;
    this.connection = opts.connection;
    this.programId = opts.programId ?? CUSP_PROGRAM_ID;
    this.wallet = opts.wallet ?? readOnlyWallet;
    this.walletKey = this.wallet.publicKey;
    this.commitment = opts.commitment ?? "confirmed";
    this.pdas = new CuspPdas(this.programId);
    const provider = new AnchorProvider(this.connection, this.wallet, { commitment: this.commitment, preflightCommitment: this.commitment });
    this.program = new Program<Cusp>({ ...(idlJson as Cusp), address: this.programId.toBase58() }, provider);
  }

  // ---------------------------------------------------------------- transactions

  private async send(ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<TxResult> {
    if (this.walletKey.equals(PublicKey.default)) throw new Error("CuspClient was created without a wallet");
    const tx = new Transaction().add(...ixs);
    tx.feePayer = this.walletKey;
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash(this.commitment);
    tx.recentBlockhash = blockhash;
    if (signers.length) tx.partialSign(...signers);
    const signed = await this.wallet.signTransaction(tx);
    let signature: string;
    try {
      signature = await this.connection.sendRawTransaction(signed.serialize(), { preflightCommitment: this.commitment });
    } catch (e) {
      const logs: string[] = (e as { logs?: string[] }).logs ?? [];
      const code = errorCode(logs);
      throw new CuspTxError(code ? `CUSP transaction failed: ${code}` : `transaction failed: ${(e as Error).message}`, code, logs);
    }
    const res = await this.connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, this.commitment);
    if (res.value.err) {
      const tx = await this.connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const logs = tx?.meta?.logMessages ?? [];
      const code = errorCode(logs);
      throw new CuspTxError(`CUSP transaction failed: ${code ?? JSON.stringify(res.value.err)}`, code, logs);
    }
    return { signature };
  }

  private get m() {
    return this.program.methods;
  }

  /** The two accounts `emit_cpi!` adds to every instruction. */
  private get evt() {
    return { eventAuthority: this.pdas.eventAuthority(), program: this.programId };
  }

  private ata(owner: PublicKey, mint: PublicKey): PublicKey {
    return getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
  }

  private ensureAta(owner: PublicKey, mint: PublicKey): TransactionInstruction {
    return createAssociatedTokenAccountIdempotentInstruction(this.walletKey, this.ata(owner, mint), owner, mint, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
  }

  private async usdcMint(): Promise<PublicKey> {
    return (await this.cachedConfig()).usdcMint;
  }

  private async cachedConfig(): Promise<ConfigView> {
    if (!this.configCache) this.configCache = await this.getConfig();
    return this.configCache;
  }

  private async mustBlock(block: PublicKey): Promise<BlockView> {
    const b = await this.getBlock(block);
    if (!b) throw new Error(`no block at ${block.toBase58()}`);
    return b;
  }

  private async mustModel(model: PublicKey): Promise<ModelView> {
    const m = await this.getModel(model);
    if (!m) throw new Error(`no model at ${model.toBase58()}`);
    return m;
  }

  // ---------------------------------------------------------------- reads

  /**
   * The CUSP events a confirmed transaction emitted. Events are self-CPIs signed by the event authority
   * (`emit_cpi!`), so they are read from the inner instructions, not from logs, and cannot be forged by a log line.
   */
  async eventsOf(signature: string): Promise<CuspEvent[]> {
    const tx = await this.connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    return tx ? this.decodeEvents(tx) : [];
  }

  /** Decode the CUSP events in a transaction fetched with `getTransaction`. */
  decodeEvents(tx: VersionedTransactionResponse): CuspEvent[] {
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }).keySegments().flat();
    const authority = this.pdas.eventAuthority();
    const out: CuspEvent[] = [];
    for (const group of tx.meta?.innerInstructions ?? []) {
      for (const ix of group.instructions) {
        if (!keys[ix.programIdIndex]?.equals(this.programId)) continue;
        // The program checks that the event authority signed; a lookalike CPI from another program never reaches here.
        if (ix.accounts.length !== 1 || !keys[ix.accounts[0]]?.equals(authority)) continue;
        const data = anchorUtils.bytes.bs58.decode(ix.data);
        if (data.length < 8 || !EVENT_IX_TAG.every((b, i) => data[i] === b)) continue;
        const ev = this.program.coder.events.decode(Buffer.from(data.subarray(8)).toString("base64"));
        if (ev) out.push(ev as CuspEvent);
      }
    }
    return out;
  }

  /** Every account of one type matching `filters`: from the indexer when one is configured, else getProgramAccounts. */
  private async all(ns: IndexedNamespace, filters: MemcmpFilter[] = []): Promise<{ publicKey: PublicKey; account: Raw }[]> {
    if (!this.accounts) return (this.program.account[ns] as unknown as { all(f: MemcmpFilter[]): Promise<{ publicKey: PublicKey; account: Raw }[]> }).all(filters);
    const rows = await this.accounts.all(ns, filters);
    // Program converts IDL names to camelCase, so the coder knows each account by its namespace name ("modelEntry").
    return rows.map((r) => ({ publicKey: r.publicKey, account: this.program.coder.accounts.decode(ns, r.data) }));
  }

  async chainTime(): Promise<number> {
    const slot = await this.connection.getSlot(this.commitment);
    const t = await this.connection.getBlockTime(slot);
    return t ?? Math.floor(Date.now() / 1000);
  }

  async getConfig(): Promise<ConfigView> {
    const address = this.pdas.config();
    const c: Raw = await this.program.account.config.fetch(address);
    const view: ConfigView = {
      address,
      admin: c.admin,
      pendingAdmin: c.pendingAdmin,
      guardian: c.guardian,
      usdcMint: c.usdcMint,
      treasury: c.treasury,
      feeRecipient: c.feeRecipient,
      attestor: c.attestor,
      emergency: c.emergency,
      paused: false,
      pauseSet: c.paused,
      pauseExpiresAt: num(c.pauseExpiresAt),
      frozen: false,
      frozenUntil: num(c.frozenUntil),
      haltedSecs: 0,
      haltAccumSecs: num(c.haltAccumSecs),
      haltStartedAt: num(c.haltStartedAt),
      minBidDeposit: big(c.minBidDeposit),
      devOwed: big(c.devOwed),
      primaryFeeBps: c.primaryFeeBps,
      resaleFeeBps: c.resaleFeeBps,
      advanceBps: c.advanceBps,
      bondBps: c.bondBps,
      penaltyBps: c.penaltyBps,
      maxDevShareBps: c.maxDevShareBps,
      bondMarginBps: c.bondMarginBps,
      minTpmCoverageBps: c.minTpmCoverageBps,
      defaultAvailabilityBps: c.defaultAvailabilityBps,
      minProviderBond: big(c.minProviderBond),
      channelDisputeSecs: num(c.channelDisputeSecs),
      settleGraceSecs: num(c.settleGraceSecs),
      clearGraceSecs: num(c.clearGraceSecs),
      maxClockStopSecs: num(c.maxClockStopSecs),
      expiryClaimSecs: num(c.expiryClaimSecs),
      providers: big(c.providers),
      blocks: big(c.blocks),
      models: big(c.models),
      feesCollected: big(c.feesCollected),
      devFeesPaid: big(c.devFeesPaid),
    };
    // Pauses and freezes lapse on their own: report what holds now, on the chain clock.
    const now = await this.chainTime();
    const halt = { paused: view.pauseSet, pauseExpiresAt: view.pauseExpiresAt, frozenUntil: view.frozenUntil, haltAccumSecs: view.haltAccumSecs, haltStartedAt: view.haltStartedAt };
    view.paused = isPaused(halt, now);
    view.frozen = isFrozen(halt, now);
    view.haltedSecs = haltedSecs(halt, now);
    this.configCache = view;
    return view;
  }

  private modelView(address: PublicKey, m: Raw): ModelView {
    return {
      address,
      modelId: m.modelId,
      weightsHash: bytesToHex(Uint8Array.from(m.weightsHash)),
      developer: m.developer,
      devShareBps: m.devShareBps,
      verified: m.verified,
      devOwed: big(m.devOwed),
      registrar: m.registrar,
      blocks: m.blocks,
      tokensSold: big(m.tokensSold),
      tokensDelivered: big(m.tokensDelivered),
      devEarned: big(m.devEarned),
      registeredAt: num(m.registeredAt),
    };
  }

  async getModel(modelIdOrAddress: string | PublicKey): Promise<ModelView | null> {
    const address = typeof modelIdOrAddress === "string" ? this.pdas.model(modelIdOrAddress) : modelIdOrAddress;
    const m = await this.program.account.modelEntry.fetchNullable(address);
    return m ? this.modelView(address, m) : null;
  }

  async listModels(): Promise<ModelView[]> {
    const all = await this.all("modelEntry");
    return all.map((a) => this.modelView(a.publicKey, a.account)).sort((a, b) => a.modelId.localeCompare(b.modelId));
  }

  private providerView(address: PublicKey, p: Raw): ProviderView {
    const v = {
      address,
      authority: p.authority,
      receiptSigners: (p.receiptSigners as PublicKey[]).filter((k) => !k.equals(PublicKey.default)),
      statementSigner: p.statementSigner,
      manifestHash: bytesToHex(Uint8Array.from(p.manifestHash)),
      name: p.name,
      bondVault: p.bondVault,
      bondTotal: big(p.bondTotal),
      earned: big(p.earned),
      bondLocked: big(p.bondLocked),
      bondFree: big(p.bondTotal) - big(p.bondLocked),
      bondSlashed: big(p.bondSlashed),
      nextBlockId: big(p.nextBlockId),
      blocksListed: p.blocksListed,
      blocksSettled: p.blocksSettled,
      blocksSlashed: p.blocksSlashed,
      blocksCancelled: p.blocksCancelled,
      tokensSold: big(p.tokensSold),
      tokensDelivered: big(p.tokensDelivered),
      tokensMissed: big(p.tokensMissed),
      tokensExpired: big(p.tokensExpired),
      vouchersSettled: big(p.vouchersSettled),
      latencyMsSum: big(p.latencyMsSum),
      latencySamples: big(p.latencySamples),
      latencyMsMax: p.latencyMsMax,
      probesOk: big(p.probesOk),
      probesTotal: big(p.probesTotal),
      spotChecksPassed: p.spotChecksPassed,
      spotChecksFailed: p.spotChecksFailed,
      scoreBps: p.scoreBps,
      registeredAt: num(p.registeredAt),
    };
    return { ...v, score: scoreBreakdown(v) };
  }

  async getProvider(authorityOrAddress: PublicKey): Promise<ProviderView | null> {
    let p = await this.program.account.provider.fetchNullable(authorityOrAddress);
    let address = authorityOrAddress;
    if (!p) {
      address = this.pdas.provider(authorityOrAddress);
      p = await this.program.account.provider.fetchNullable(address);
    }
    return p ? this.providerView(address, p) : null;
  }

  async listProviders(): Promise<ProviderView[]> {
    const all = await this.all("provider");
    return all.map((a) => this.providerView(a.publicKey, a.account)).sort((a, b) => b.scoreBps - a.scoreBps);
  }

  private blockView(address: PublicKey, b: Raw): BlockView {
    return {
      address,
      provider: b.provider,
      providerAuthority: b.providerAuthority,
      model: b.model,
      blockId: big(b.blockId),
      claimMint: b.claimMint,
      escrow: b.escrow,
      quantity: big(b.quantity),
      reservePrice: big(b.reservePrice),
      minTpm: big(b.minTpm),
      deliveryMonth: b.deliveryMonth,
      commitEnd: num(b.commitEnd),
      revealEnd: num(b.revealEnd),
      windowStart: num(b.windowStart),
      windowEnd: num(b.windowEnd),
      primaryFeeBps: b.primaryFeeBps,
      resaleFeeBps: b.resaleFeeBps,
      advanceBps: b.advanceBps,
      bondBps: b.bondBps,
      penaltyBps: b.penaltyBps,
      channelDisputeSecs: num(b.channelDisputeSecs),
      settleGraceSecs: num(b.settleGraceSecs),
      clearGraceSecs: num(b.clearGraceSecs),
      maxClockStopSecs: num(b.maxClockStopSecs),
      expiryClaimSecs: num(b.expiryClaimSecs),
      haltBase: num(b.haltBase),
      state: stateName(b.state),
      bidsCommitted: b.bidsCommitted,
      bidsRevealed: b.bidsRevealed,
      bidsSettled: b.bidsSettled,
      clearingPrice: big(b.clearingPrice),
      sold: big(b.sold),
      proceeds: big(b.proceeds),
      advancePaid: big(b.advancePaid),
      feePaid: big(b.feePaid),
      escrowReleased: big(b.escrowReleased),
      delivered: big(b.delivered),
      missed: big(b.missed),
      expired: big(b.expired),
      bondLocked: big(b.bondLocked),
      bondShortfall: big(b.bondShortfall),
      bondSlashed: big(b.bondSlashed),
      refundPool: big(b.refundPool),
      refundPart: big(b.refundPart),
      penaltyPart: big(b.penaltyPart),
      refundsPaid: big(b.refundsPaid),
      resaleVolume: big(b.resaleVolume),
      resaleUsdc: big(b.resaleUsdc),
      lastResalePrice: big(b.lastResalePrice),
      clearedAt: num(b.clearedAt),
      settledAt: num(b.settledAt),
      openChannels: b.openChannels,
      openListings: b.openListings,
      refundChannels: b.refundChannels,
      refundsClaimed: b.refundsClaimed,
      feesAccrued: big(b.feesAccrued),
      devFeesAccrued: big(b.devFeesAccrued),
      feesSwept: big(b.feesSwept),
      needsSweep: big(b.feesAccrued) !== big(b.feesSwept) || big(b.syncedSold) !== big(b.sold) || big(b.syncedDelivered) !== big(b.delivered) || !b.counted,
      availabilityBps: b.availabilityBps,
      availabilityAttested: b.availabilityAttested,
      expiryPool: big(b.expiryPool),
      expiryPaid: big(b.expiryPaid),
      expiryRedeemed: big(b.expiryRedeemed),
      pendingSettlements: b.pendingSettlements,
    };
  }

  async getBlock(block: PublicKey): Promise<BlockView | null> {
    const b = await this.program.account.block.fetchNullable(block);
    return b ? this.blockView(block, b) : null;
  }

  async listBlocks(filter: { provider?: PublicKey; model?: PublicKey; state?: BlockState } = {}): Promise<BlockView[]> {
    const filters: MemcmpFilter[] = [];
    if (filter.provider) filters.push({ memcmp: { offset: 8, bytes: filter.provider.toBase58() } });
    if (filter.model) filters.push({ memcmp: { offset: 8 + 64, bytes: filter.model.toBase58() } });
    const all = await this.all("block", filters);
    return all
      .map((a) => this.blockView(a.publicKey, a.account))
      .filter((b) => !filter.state || b.state === filter.state)
      .sort((a, b) => b.commitEnd - a.commitEnd);
  }

  async blockTime(b: Pick<BlockView, "haltBase" | "maxClockStopSecs">, now?: number): Promise<number> {
    const wall = now ?? (await this.chainTime());
    const c = await this.getConfig();
    return blockClock(b, { ...c, paused: c.pauseSet }, wall);
  }

  async blockPhase(b: BlockView, now?: number): Promise<BlockPhase> {
    // Deadlines are on the block's clock, which halts stop (up to the block's cap).
    const t = await this.blockTime(b, now);
    if (b.state === "cancelled") return "cancelled";
    if (b.state === "settled") return "settled";
    if (b.state === "bidding") return t < b.commitEnd ? "commit" : t < b.revealEnd ? "reveal" : "clearing";
    if (t <= b.windowEnd) return "delivery";
    if (t <= b.windowEnd + b.settleGraceSecs) return "grace";
    return "settling";
  }

  async getBook(block: PublicKey): Promise<BookEntryView[]> {
    const book: Raw = await this.program.account.bidBook.fetchNullable(this.pdas.book(block));
    if (!book) return [];
    return book.entries.map((e: Raw) => ({ bidder: e.bidder, price: big(e.price), qty: big(e.qty), alloc: big(e.alloc) }));
  }

  async getBid(block: PublicKey, bidder: PublicKey): Promise<BidView | null> {
    const address = this.pdas.bid(block, bidder);
    const b: Raw = await this.program.account.bid.fetchNullable(address);
    if (!b) return null;
    return {
      address,
      block: b.block,
      bidder: b.bidder,
      rentPayer: b.rentPayer,
      commitment: bytesToHex(Uint8Array.from(b.commitment)),
      deposit: big(b.deposit),
      price: big(b.price),
      qty: big(b.qty),
      revealed: b.revealed,
      committedAt: num(b.committedAt),
    };
  }

  private channelView(address: PublicKey, c: Raw): ChannelView {
    const deposited = big(c.deposited);
    const settled = big(c.settled);
    const missed = big(c.missed);
    const pending = big(c.pendingCumulative);
    const committed = pending > settled ? pending : settled;
    return {
      address,
      block: c.block,
      owner: c.owner,
      rentPayer: c.rentPayer,
      signer: c.signer,
      policy: policyView(c.policy),
      vault: c.vault,
      deposited,
      settled,
      missed,
      pendingCumulative: committed,
      pendingSince: num(c.pendingSince),
      available: deposited - committed - missed,
      refundPaid: c.refundPaid,
      closeRequestedAt: num(c.closeRequestedAt),
      openedAt: num(c.openedAt),
    };
  }

  async getChannel(block: PublicKey, owner: PublicKey): Promise<ChannelView | null> {
    return this.getChannelAt(this.pdas.channel(block, owner));
  }

  async getChannelAt(channel: PublicKey): Promise<ChannelView | null> {
    const c = await this.program.account.channel.fetchNullable(channel);
    return c ? this.channelView(channel, c) : null;
  }

  async listChannels(filter: { owner?: PublicKey; block?: PublicKey; signer?: PublicKey } = {}): Promise<ChannelView[]> {
    const filters: MemcmpFilter[] = [];
    if (filter.block) filters.push({ memcmp: { offset: 8, bytes: filter.block.toBase58() } });
    if (filter.owner) filters.push({ memcmp: { offset: 8 + 32, bytes: filter.owner.toBase58() } });
    // block, owner, rent_payer, then signer.
    if (filter.signer) filters.push({ memcmp: { offset: 8 + 96, bytes: filter.signer.toBase58() } });
    const all = await this.all("channel", filters);
    return all.map((a) => this.channelView(a.publicKey, a.account));
  }

  private listingView(address: PublicKey, l: Raw): ListingView {
    return {
      address,
      block: l.block,
      seller: l.seller,
      rentPayer: l.rentPayer,
      listingId: big(l.listingId),
      vault: l.vault,
      price: big(l.price),
      remaining: big(l.remaining),
      sold: big(l.sold),
      listedAt: num(l.listedAt),
    };
  }

  async getListing(listing: PublicKey): Promise<ListingView | null> {
    const l = await this.program.account.listing.fetchNullable(listing);
    return l ? this.listingView(listing, l) : null;
  }

  async listListings(filter: { block?: PublicKey; seller?: PublicKey } = {}): Promise<ListingView[]> {
    const filters: MemcmpFilter[] = [];
    if (filter.block) filters.push({ memcmp: { offset: 8, bytes: filter.block.toBase58() } });
    if (filter.seller) filters.push({ memcmp: { offset: 8 + 32, bytes: filter.seller.toBase58() } });
    const all = await this.all("listing", filters);
    return all.map((a) => this.listingView(a.publicKey, a.account)).sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  }

  async getCurve(): Promise<CurveRow[]> {
    const [blocks, models] = await Promise.all([this.listBlocks(), this.listModels()]);
    const names = new Map(models.map((m) => [m.address.toBase58(), m.modelId]));
    const rows = new Map<string, CurveRow & { primaryUsdc: bigint; resaleUsdcSum: bigint; lastAt: number }>();
    for (const b of blocks) {
      if (b.state !== "cleared" && b.state !== "settled") continue;
      const key = `${b.model.toBase58()}:${b.deliveryMonth}`;
      const r = rows.get(key) ?? {
        model: b.model,
        modelId: names.get(b.model.toBase58()) ?? b.model.toBase58(),
        deliveryMonth: b.deliveryMonth,
        blocks: 0,
        primaryPrice: 0n,
        primaryVolume: 0n,
        resalePrice: 0n,
        resaleVolume: 0n,
        lastResalePrice: 0n,
        primaryUsdc: 0n,
        resaleUsdcSum: 0n,
        lastAt: 0,
      };
      r.blocks += 1;
      r.primaryVolume += b.sold;
      r.primaryUsdc += b.sold * b.clearingPrice;
      r.resaleVolume += b.resaleVolume;
      r.resaleUsdcSum += b.resaleUsdc;
      if (b.lastResalePrice > 0n && b.clearedAt >= r.lastAt) {
        r.lastResalePrice = b.lastResalePrice;
        r.lastAt = b.clearedAt;
      }
      rows.set(key, r);
    }
    return [...rows.values()]
      .map(({ primaryUsdc, resaleUsdcSum, lastAt: _lastAt, ...r }) => ({
        ...r,
        primaryPrice: r.primaryVolume > 0n ? primaryUsdc / r.primaryVolume : 0n,
        resalePrice: r.resaleVolume > 0n ? (resaleUsdcSum * TOKENS_PER_PRICE_UNIT) / r.resaleVolume : 0n,
      }))
      .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.deliveryMonth - b.deliveryMonth);
  }

  async usdcBalance(owner: PublicKey): Promise<bigint> {
    return this.tokenBalance(this.ata(owner, await this.usdcMint()));
  }

  async claimBalance(owner: PublicKey, block: PublicKey): Promise<bigint> {
    return this.tokenBalance(this.ata(owner, this.pdas.claimMint(block)));
  }

  private async tokenBalance(account: PublicKey): Promise<bigint> {
    try {
      const b = await this.connection.getTokenAccountBalance(account, this.commitment);
      return BigInt(b.value.amount);
    } catch {
      return 0n;
    }
  }

  // ---------------------------------------------------------------- admin and attestation

  private configArgs(p: ConfigParamsInput) {
    return {
      primaryFeeBps: p.primaryFeeBps,
      resaleFeeBps: p.resaleFeeBps,
      advanceBps: p.advanceBps,
      bondBps: p.bondBps,
      penaltyBps: p.penaltyBps,
      maxDevShareBps: p.maxDevShareBps,
      bondMarginBps: p.bondMarginBps,
      minTpmCoverageBps: p.minTpmCoverageBps,
      defaultAvailabilityBps: p.defaultAvailabilityBps,
      minProviderBond: bn(p.minProviderBond),
      minBidDeposit: bn(p.minBidDeposit),
      channelDisputeSecs: bn(p.channelDisputeSecs),
      settleGraceSecs: bn(p.settleGraceSecs),
      clearGraceSecs: bn(p.clearGraceSecs),
      maxClockStopSecs: bn(p.maxClockStopSecs),
      expiryClaimSecs: bn(p.expiryClaimSecs),
    };
  }

  private programDataAddress(): PublicKey {
    return PublicKey.findProgramAddressSync([this.programId.toBuffer()], BPF_LOADER_UPGRADEABLE_PROGRAM_ID)[0];
  }

  async programUpgradeAuthority(): Promise<PublicKey | null> {
    const acct = await this.connection.getAccountInfo(this.programDataAddress(), this.commitment);
    if (!acct || !acct.owner.equals(BPF_LOADER_UPGRADEABLE_PROGRAM_ID)) throw new Error("program is not deployed with the upgradeable loader");
    // bincode ProgramData header: u32 variant (3), u64 slot, Option<Pubkey>.
    if (acct.data.readUInt32LE(0) !== 3) throw new Error("not a ProgramData account");
    return acct.data[12] === 1 ? new PublicKey(acct.data.subarray(13, 45)) : null;
  }

  private async adminSend(ix: TransactionInstruction): Promise<TxResult> {
    const r = await this.send([ix]);
    this.configCache = null;
    return r;
  }

  async initConfig(input: { usdcMint: PublicKey; admin: PublicKey; roles: ProtocolRoles; params: ConfigParamsInput }): Promise<TxResult> {
    const ix = await this.m
      .initConfig(input.admin, { ...input.roles }, this.configArgs(input.params))
      .accountsStrict({
        authority: this.walletKey,
        cuspProgram: this.programId,
        programData: this.programDataAddress(),
        config: this.pdas.config(),
        usdcMint: input.usdcMint,
        treasury: this.pdas.treasury(),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    return this.adminSend(ix);
  }

  private adminOnly() {
    return { admin: this.walletKey, config: this.pdas.config(), ...this.evt };
  }

  private emergencyOnly() {
    return { signer: this.walletKey, config: this.pdas.config(), ...this.evt };
  }

  async updateConfig(params: ConfigParamsInput): Promise<TxResult> {
    const ix = await this.m.updateConfig(this.configArgs(params)).accountsStrict(this.adminOnly()).instruction();
    return this.adminSend(ix);
  }

  async setRole(role: RoleName, key: PublicKey): Promise<TxResult> {
    const ix = await this.m.setRole(roleArg(role), key).accountsStrict(this.adminOnly()).instruction();
    return this.adminSend(ix);
  }

  async proposeAdmin(newAdmin: PublicKey): Promise<TxResult> {
    const ix = await this.m.proposeAdmin(newAdmin).accountsStrict(this.adminOnly()).instruction();
    return this.adminSend(ix);
  }

  async acceptAdmin(): Promise<TxResult> {
    const ix = await this.m.acceptAdmin().accountsStrict({ pendingAdmin: this.walletKey, config: this.pdas.config(), ...this.evt }).instruction();
    return this.adminSend(ix);
  }

  async setPaused(paused: boolean): Promise<TxResult> {
    const ix = await this.m.setPaused(paused).accountsStrict(this.emergencyOnly()).instruction();
    return this.adminSend(ix);
  }

  async freeze(): Promise<TxResult> {
    return this.adminSend(await this.m.freeze().accountsStrict(this.emergencyOnly()).instruction());
  }

  async unfreeze(): Promise<TxResult> {
    return this.adminSend(await this.m.unfreeze().accountsStrict(this.emergencyOnly()).instruction());
  }

  async removeRole(role: "guardian" | "attestor"): Promise<TxResult> {
    return this.adminSend(await this.m.removeRole(roleArg(role)).accountsStrict(this.emergencyOnly()).instruction());
  }

  async withdrawTreasury(amount: bigint): Promise<TxResult> {
    const c = await this.getConfig();
    const ix = await this.m
      .withdrawTreasury(bn(amount))
      .accountsStrict({
        admin: this.walletKey,
        config: c.address,
        usdcMint: c.usdcMint,
        treasury: c.treasury,
        destination: this.ata(c.feeRecipient, c.usdcMint),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([this.ensureAta(c.feeRecipient, c.usdcMint), ix]);
  }

  async verifyModel(modelIdOrAddress: string | PublicKey, verified: boolean): Promise<TxResult> {
    const model = typeof modelIdOrAddress === "string" ? this.pdas.model(modelIdOrAddress) : modelIdOrAddress;
    const ix = await this.m.verifyModel(verified).accountsStrict({ admin: this.walletKey, config: this.pdas.config(), model, ...this.evt }).instruction();
    return this.send([ix]);
  }

  async claimDevFees(modelIdOrAddress: string | PublicKey): Promise<TxResult> {
    const model = await this.mustModel(typeof modelIdOrAddress === "string" ? this.pdas.model(modelIdOrAddress) : modelIdOrAddress);
    const usdc = await this.usdcMint();
    const ix = await this.m
      .claimDevFees()
      .accountsStrict({
        config: this.pdas.config(),
        usdcMint: usdc,
        model: model.address,
        treasury: this.pdas.treasury(),
        developerUsdc: this.ata(model.developer, usdc),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([this.ensureAta(model.developer, usdc), ix]);
  }

  async reportMiss(input: { block: PublicKey; channel: PublicKey; tokens: bigint; evidence: string }): Promise<TxResult> {
    const b = await this.mustBlock(input.block);
    const ix = await this.m
      .reportMiss(bn(input.tokens), hex32(input.evidence))
      .accountsStrict({ attestor: this.walletKey, config: this.pdas.config(), provider: b.provider, block: input.block, channel: input.channel, ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  async attestProvider(a: AttestationInputView): Promise<TxResult> {
    const ix = await this.m
      .attestProvider({
        latencyMsSum: bn(a.latencyMsSum),
        latencySamples: a.latencySamples,
        latencyMsMax: a.latencyMsMax,
        probesOk: a.probesOk,
        probesTotal: a.probesTotal,
        spotPassed: a.spotPassed,
        spotFailed: a.spotFailed,
        evidence: hex32(a.evidence),
      })
      .accountsStrict({ attestor: this.walletKey, config: this.pdas.config(), provider: a.provider, ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  async attestAvailability(input: { block: PublicKey; availabilityBps: number; evidence: string }): Promise<TxResult> {
    const ix = await this.m
      .attestAvailability(input.availabilityBps, hex32(input.evidence))
      .accountsStrict({ attestor: this.walletKey, config: this.pdas.config(), block: input.block, ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  // ---------------------------------------------------------------- models and providers

  async registerModel(input: { modelId: string; weightsHash: string; developer: PublicKey; devShareBps: number }): Promise<TxResult & { model: PublicKey }> {
    const model = this.pdas.model(input.modelId);
    const ix = await this.m
      .registerModel(Array.from(modelHash(input.modelId)), input.modelId, hex32(input.weightsHash), input.developer, input.devShareBps)
      .accountsStrict({ registrar: this.walletKey, config: this.pdas.config(), model, systemProgram: SystemProgram.programId, ...this.evt })
      .instruction();
    const usdc = await this.usdcMint();
    // The developer's USDC account must exist for fee routing.
    return { ...(await this.send([this.ensureAta(input.developer, usdc), ix])), model };
  }

  async updateModel(input: { modelId: string; newDeveloper: PublicKey; devShareBps: number }): Promise<TxResult> {
    const ix = await this.m
      .updateModel(input.newDeveloper, input.devShareBps)
      .accountsStrict({ developer: this.walletKey, config: this.pdas.config(), model: this.pdas.model(input.modelId) })
      .instruction();
    const usdc = await this.usdcMint();
    return this.send([this.ensureAta(input.newDeveloper, usdc), ix]);
  }

  private bondAccounts(usdc: PublicKey) {
    const provider = this.pdas.provider(this.walletKey);
    return {
      authority: this.walletKey,
      config: this.pdas.config(),
      usdcMint: usdc,
      provider,
      bondVault: this.pdas.bondVault(provider),
      authorityUsdc: this.ata(this.walletKey, usdc),
      tokenProgram: TOKEN_PROGRAM_ID,
      ...this.evt,
    };
  }

  async registerProvider(input: { name: string; manifestHash: Uint8Array; receiptSigners: PublicKey[]; statementSigner?: PublicKey; bond: bigint }): Promise<TxResult & { provider: PublicKey }> {
    const usdc = await this.usdcMint();
    const provider = this.pdas.provider(this.walletKey);
    if (input.receiptSigners.length > MAX_RECEIPT_SIGNERS) throw new Error(`at most ${MAX_RECEIPT_SIGNERS} receipt signers`);
    const ix = await this.m
      .registerProvider(input.name, Array.from(input.manifestHash), input.receiptSigners, input.statementSigner ?? this.walletKey, bn(input.bond))
      .accountsStrict({ ...this.bondAccounts(usdc), systemProgram: SystemProgram.programId })
      .instruction();
    return { ...(await this.send([ix])), provider };
  }

  async topUpBond(amount: bigint): Promise<TxResult> {
    const ix = await this.m.topUpBond(bn(amount)).accountsStrict(this.bondAccounts(await this.usdcMint())).instruction();
    return this.send([ix]);
  }

  async withdrawBond(amount: bigint): Promise<TxResult> {
    const ix = await this.m.withdrawBond(bn(amount)).accountsStrict(this.bondAccounts(await this.usdcMint())).instruction();
    return this.send([ix]);
  }

  async updateProvider(input: { name?: string; manifestHash?: Uint8Array; receiptSigners?: PublicKey[]; statementSigner?: PublicKey }): Promise<TxResult> {
    const ix = await this.m
      .updateProvider(input.name ?? null, input.manifestHash ? Array.from(input.manifestHash) : null, input.receiptSigners ?? null, input.statementSigner ?? null)
      .accountsStrict({ authority: this.walletKey, provider: this.pdas.provider(this.walletKey), ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  // ---------------------------------------------------------------- primary sale

  async listBlock(input: ListBlockInput): Promise<TxResult & { block: PublicKey; blockId: bigint; claimMint: PublicKey }> {
    const usdc = await this.usdcMint();
    const provider = this.pdas.provider(this.walletKey);
    const p = await this.getProvider(provider);
    if (!p) throw new Error("register as a provider first");
    const blockId = p.nextBlockId;
    const block = this.pdas.block(provider, blockId);
    const model = typeof input.model === "string" ? this.pdas.model(input.model) : input.model;
    const ix = await this.m
      .listBlock(bn(blockId), {
        quantity: bn(input.quantity),
        reservePrice: bn(input.reservePrice),
        minTpm: bn(input.minTpm),
        deliveryMonth: input.deliveryMonth,
        commitEnd: bn(input.commitEnd),
        revealEnd: bn(input.revealEnd),
        windowStart: bn(input.windowStart),
        windowEnd: bn(input.windowEnd),
      })
      .accountsStrict({
        authority: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        provider,
        model,
        block,
        claimMint: this.pdas.claimMint(block),
        escrow: this.pdas.escrow(block),
        book: this.pdas.book(block),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    return { ...(await this.send([ix])), block, blockId, claimMint: this.pdas.claimMint(block) };
  }

  async commitBid(input: { block: PublicKey; price: bigint; qty: bigint; deposit?: bigint; bidder?: Keypair }): Promise<TxResult & { sealed: SealedBid }> {
    const usdc = await this.usdcMint();
    const salt = randomSalt();
    const bidder = input.bidder?.publicKey ?? this.walletKey;
    const claimMint = this.pdas.claimMint(input.block);
    const commitment = bidCommitment(input.block, bidder, input.price, input.qty, salt);
    // Default deposit: the bid's value, but at least the protocol minimum (any excess is refunded at settlement).
    const value = (input.qty * input.price + TOKENS_PER_PRICE_UNIT - 1n) / TOKENS_PER_PRICE_UNIT;
    const minimum = (await this.cachedConfig()).minBidDeposit;
    const deposit = input.deposit ?? (value > minimum ? value : minimum);
    const ix = await this.m
      .commitBid(Array.from(commitment), bn(deposit))
      .accountsStrict({
        payer: this.walletKey,
        bidder,
        config: this.pdas.config(),
        usdcMint: usdc,
        block: input.block,
        bid: this.pdas.bid(input.block, bidder),
        escrow: this.pdas.escrow(input.block),
        bidderUsdc: this.ata(bidder, usdc),
        claimMint,
        bidderClaims: this.ata(bidder, claimMint),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    const sealed: SealedBid = {
      block: input.block.toBase58(),
      bidder: bidder.toBase58(),
      price: input.price.toString(),
      qty: input.qty.toString(),
      deposit: deposit.toString(),
      salt: bytesToHex(salt),
      commitment: bytesToHex(commitment),
    };
    return { ...(await this.send([ix], input.bidder ? [input.bidder] : [])), sealed };
  }

  async revealBid(sealed: SealedBid): Promise<TxResult> {
    const block = new PublicKey(sealed.block);
    const ix = await this.m
      .revealBid(bn(BigInt(sealed.price)), bn(BigInt(sealed.qty)), hex32(sealed.salt))
      .accountsStrict({ bidder: this.walletKey, config: this.pdas.config(), block, bid: this.pdas.bid(block, this.walletKey), book: this.pdas.book(block), ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  async clearAuction(block: PublicKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const usdc = await this.usdcMint();
    const ix = await this.m
      .clearAuction()
      .accountsStrict({
        cranker: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        provider: b.provider,
        bondVault: this.pdas.bondVault(b.provider),
        model: b.model,
        block,
        book: this.pdas.book(block),
        escrow: b.escrow,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([ix]);
  }

  async settleBid(block: PublicKey, bidder: PublicKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const usdc = await this.usdcMint();
    const bid = await this.getBid(block, bidder);
    if (!bid) throw new Error(`no bid by ${bidder.toBase58()} on ${block.toBase58()}`);
    const ix = await this.m
      .settleBid()
      .accountsStrict({
        payer: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        block,
        book: this.pdas.book(block),
        bid: bid.address,
        bidder,
        rentPayer: bid.rentPayer,
        escrow: b.escrow,
        claimMint: b.claimMint,
        bidderUsdc: this.ata(bidder, usdc),
        bidderClaims: this.ata(bidder, b.claimMint),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    return this.send([ix]);
  }

  async cancelBlock(block: PublicKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const ix = await this.m
      .cancelBlock()
      .accountsStrict({ signer: this.walletKey, config: this.pdas.config(), provider: b.provider, block, ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  // ---------------------------------------------------------------- channels

  async openChannel(input: { block: PublicKey; amount: bigint; signer: PublicKey; policy?: SignerPolicy; owner?: Keypair }): Promise<TxResult & { channel: PublicKey }> {
    const b = await this.mustBlock(input.block);
    const owner = input.owner?.publicKey ?? this.walletKey;
    const channel = this.pdas.channel(input.block, owner);
    const ix = await this.m
      .openChannel(bn(input.amount), input.signer, policyArg(input.policy ?? OPEN_SIGNER_POLICY))
      .accountsStrict({
        payer: this.walletKey,
        owner,
        config: this.pdas.config(),
        block: input.block,
        channel,
        channelVault: this.pdas.channelVault(channel),
        claimMint: b.claimMint,
        ownerClaims: this.ata(owner, b.claimMint),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    return { ...(await this.send([ix], input.owner ? [input.owner] : [])), channel };
  }

  async fundChannel(input: { block: PublicKey; amount: bigint }): Promise<TxResult> {
    const b = await this.mustBlock(input.block);
    const channel = this.pdas.channel(input.block, this.walletKey);
    const ix = await this.m
      .fundChannel(bn(input.amount))
      .accountsStrict({
        owner: this.walletKey,
        config: this.pdas.config(),
        block: input.block,
        channel,
        channelVault: this.pdas.channelVault(channel),
        claimMint: b.claimMint,
        ownerClaims: this.ata(this.walletKey, b.claimMint),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([ix]);
  }

  async settleVouchers(vouchers: Voucher[]): Promise<TxResult[]> {
    const usdc = await this.usdcMint();
    const pairs: TransactionInstruction[][] = [];
    for (const v of vouchers) {
      const channel = new PublicKey(v.channel);
      const c = await this.getChannelAt(channel);
      if (!c) throw new Error(`no channel at ${v.channel}`);
      const b = await this.mustBlock(c.block);
      const cumulative = BigInt(v.cumulative);
      const expiresAt = voucherExpiry(v);
      const verifyIx = Ed25519Program.createInstructionWithPublicKey({
        publicKey: c.signer.toBytes(),
        message: voucherMessage(channel, cumulative, expiresAt),
        signature: hexToBytes(v.signature),
      });
      const settleIx = await this.m
        .settleChannel(bn(cumulative), bn(expiresAt))
        .accountsStrict({
          relayer: this.walletKey,
          config: this.pdas.config(),
          usdcMint: usdc,
          provider: b.provider,
          bondVault: this.pdas.bondVault(b.provider),
          block: c.block,
          channel,
          channelVault: c.vault,
          claimMint: b.claimMint,
          escrow: b.escrow,
          instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          ...this.evt,
        })
        .instruction();
      pairs.push([verifyIx, settleIx]);
    }
    const out: TxResult[] = [];
    for (let i = 0; i < pairs.length; i += 2) out.push(await this.send(pairs.slice(i, i + 2).flat()));
    return out;
  }

  async settleBatch(vouchers: Voucher[]): Promise<TxResult[]> {
    const usdc = await this.usdcMint();
    // Group by block, keeping each channel's newest voucher.
    const byBlock = new Map<string, { block: BlockView; entries: { channel: PublicKey; vault: PublicKey; signer: PublicKey; v: Voucher }[] }>();
    const newest = new Map<string, Voucher>();
    for (const v of vouchers) {
      const prev = newest.get(v.channel);
      if (!prev || BigInt(v.cumulative) > BigInt(prev.cumulative)) newest.set(v.channel, v);
    }
    for (const v of newest.values()) {
      const channel = new PublicKey(v.channel);
      const c = await this.getChannelAt(channel);
      if (!c) continue; // closed since: nothing to settle
      const key = c.block.toBase58();
      if (!byBlock.has(key)) byBlock.set(key, { block: await this.mustBlock(c.block), entries: [] });
      byBlock.get(key)!.entries.push({ channel, vault: c.vault, signer: c.signer, v });
    }
    const out: TxResult[] = [];
    for (const { block: b, entries } of byBlock.values()) {
      for (let i = 0; i < entries.length; i += LEGACY_BATCH) {
        const chunk = entries.slice(i, i + LEGACY_BATCH);
        const verifyIx = ed25519Multi(chunk.map((e) => ({ publicKey: e.signer.toBytes(), message: voucherMessage(e.channel, BigInt(e.v.cumulative), voucherExpiry(e.v)), signature: hexToBytes(e.v.signature) })));
        const batchIx = await this.m
          .settleBatch(chunk.map((e) => ({ cumulative: bn(BigInt(e.v.cumulative)), expiresAt: bn(voucherExpiry(e.v)) })))
          .accountsStrict({
            relayer: this.walletKey,
            config: this.pdas.config(),
            usdcMint: usdc,
            provider: b.provider,
            bondVault: this.pdas.bondVault(b.provider),
            block: b.address,
            claimMint: b.claimMint,
            escrow: b.escrow,
            instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
            tokenProgram: TOKEN_PROGRAM_ID,
            ...this.evt,
          })
          .remainingAccounts(chunk.flatMap((e) => [
            { pubkey: e.channel, isSigner: false, isWritable: true },
            { pubkey: e.vault, isSigner: false, isWritable: true },
          ]))
          .instruction();
        out.push(await this.send([verifyIx, batchIx]));
      }
    }
    return out;
  }

  async setSigner(input: { block: PublicKey; signer: PublicKey; policy?: SignerPolicy }): Promise<TxResult> {
    const ix = await this.m
      .setSigner(input.signer, policyArg(input.policy ?? OPEN_SIGNER_POLICY))
      .accountsStrict({ owner: this.walletKey, channel: this.pdas.channel(input.block, this.walletKey), ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  async revokeSigner(block: PublicKey): Promise<TxResult> {
    const ix = await this.m.revokeSigner().accountsStrict({ owner: this.walletKey, channel: this.pdas.channel(block, this.walletKey), ...this.evt }).instruction();
    return this.send([ix]);
  }

  async finalizeSettlement(block: PublicKey, owner: PublicKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const channel = this.pdas.channel(block, owner);
    const ix = await this.m
      .finalizeSettlement()
      .accountsStrict({
        cranker: this.walletKey,
        config: this.pdas.config(),
        usdcMint: await this.usdcMint(),
        provider: b.provider,
        bondVault: this.pdas.bondVault(b.provider),
        block,
        channel,
        channelVault: this.pdas.channelVault(channel),
        claimMint: b.claimMint,
        escrow: b.escrow,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([ix]);
  }

  async cancelSettlement(block: PublicKey, owner: PublicKey): Promise<TxResult> {
    const ix = await this.m
      .cancelSettlement()
      .accountsStrict({ signer: this.walletKey, config: this.pdas.config(), block, channel: this.pdas.channel(block, owner), ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  async requestCloseChannel(block: PublicKey): Promise<TxResult> {
    const ix = await this.m
      .requestCloseChannel()
      .accountsStrict({ owner: this.walletKey, config: this.pdas.config(), block, channel: this.pdas.channel(block, this.walletKey), ...this.evt })
      .instruction();
    return this.send([ix]);
  }

  async closeChannel(block: PublicKey, owner: PublicKey = this.walletKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const channel = this.pdas.channel(block, owner);
    const c = await this.getChannelAt(channel);
    if (!c) throw new Error(`no channel at ${channel.toBase58()}`);
    // Unserved claims go back to the owner before settlement, and after it while expired claims can still be redeemed
    // (`redeemExpired`); otherwise they are burned and no claim account is needed.
    const returning = b.state !== "settled" || b.expiryPool > b.expiryPaid;
    const ix = await this.m
      .closeChannel()
      .accountsStrict({
        closer: this.walletKey,
        owner,
        rentPayer: c.rentPayer,
        config: this.pdas.config(),
        block,
        channel,
        channelVault: this.pdas.channelVault(channel),
        claimMint: b.claimMint,
        ownerClaims: returning ? this.ata(owner, b.claimMint) : null,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send(returning ? [this.ensureAta(owner, b.claimMint), ix] : [ix]);
  }

  async claimRefund(block: PublicKey, owner: PublicKey = this.walletKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const usdc = await this.usdcMint();
    const ix = await this.m
      .claimRefund()
      .accountsStrict({
        cranker: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        block,
        channel: this.pdas.channel(block, owner),
        escrow: b.escrow,
        ownerUsdc: this.ata(owner, usdc),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([this.ensureAta(owner, usdc), ix]);
  }

  // ---------------------------------------------------------------- resale

  async listResale(input: { block: PublicKey; qty: bigint; price: bigint; listingId?: bigint }): Promise<TxResult & { listing: PublicKey; listingId: bigint }> {
    const b = await this.mustBlock(input.block);
    const listingId = input.listingId ?? BigInt(Date.now());
    const listing = this.pdas.listing(input.block, this.walletKey, listingId);
    const ix = await this.m
      .listResale(bn(listingId), bn(input.qty), bn(input.price))
      .accountsStrict({
        payer: this.walletKey,
        seller: this.walletKey,
        config: this.pdas.config(),
        block: input.block,
        listing,
        listingVault: this.pdas.listingVault(listing),
        claimMint: b.claimMint,
        sellerClaims: this.ata(this.walletKey, b.claimMint),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    return { ...(await this.send([ix])), listing, listingId };
  }

  async buyResale(input: { listing: PublicKey; qty: bigint; maxPrice: bigint }): Promise<TxResult> {
    const l = await this.getListing(input.listing);
    if (!l) throw new Error(`no listing at ${input.listing.toBase58()}`);
    const b = await this.mustBlock(l.block);
    const usdc = await this.usdcMint();
    const ix = await this.m
      .buyResale(bn(input.qty), bn(input.maxPrice))
      .accountsStrict({
        buyer: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        block: l.block,
        model: b.model,
        listing: input.listing,
        listingVault: l.vault,
        claimMint: b.claimMint,
        buyerClaims: this.ata(this.walletKey, b.claimMint),
        buyerUsdc: this.ata(this.walletKey, usdc),
        sellerUsdc: this.ata(l.seller, usdc),
        escrow: b.escrow,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        ...this.evt,
      })
      .instruction();
    return this.send([this.ensureAta(l.seller, usdc), ix]);
  }

  async cancelResale(listing: PublicKey): Promise<TxResult> {
    const l = await this.getListing(listing);
    if (!l) throw new Error(`no listing at ${listing.toBase58()}`);
    const b = await this.mustBlock(l.block);
    const returning = b.state !== "settled" || b.expiryPool > b.expiryPaid;
    const ix = await this.m
      .cancelResale()
      .accountsStrict({
        closer: this.walletKey,
        seller: l.seller,
        rentPayer: l.rentPayer,
        config: this.pdas.config(),
        block: l.block,
        listing,
        listingVault: l.vault,
        claimMint: b.claimMint,
        sellerClaims: returning ? this.ata(l.seller, b.claimMint) : null,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send(returning ? [this.ensureAta(l.seller, b.claimMint), ix] : [ix]);
  }

  // ---------------------------------------------------------------- settlement

  async settleBlock(block: PublicKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const usdc = await this.usdcMint();
    const ix = await this.m
      .settleBlock()
      .accountsStrict({
        cranker: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        provider: b.provider,
        bondVault: this.pdas.bondVault(b.provider),
        block,
        escrow: b.escrow,
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([ix]);
  }

  private async sweepIx(b: BlockView): Promise<TransactionInstruction> {
    return this.m
      .sweepFees()
      .accountsStrict({
        cranker: this.walletKey,
        config: this.pdas.config(),
        usdcMint: await this.usdcMint(),
        block: b.address,
        model: b.model,
        escrow: b.escrow,
        treasury: this.pdas.treasury(),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
  }

  async sweepFees(block: PublicKey): Promise<TxResult> {
    return this.send([await this.sweepIx(await this.mustBlock(block))]);
  }

  async redeemExpired(block: PublicKey, tokens: bigint): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const usdc = await this.usdcMint();
    const ix = await this.m
      .redeemExpired(bn(tokens))
      .accountsStrict({
        holder: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        block,
        escrow: b.escrow,
        claimMint: b.claimMint,
        holderClaims: this.ata(this.walletKey, b.claimMint),
        holderUsdc: this.ata(this.walletKey, usdc),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([this.ensureAta(this.walletKey, usdc), ix]);
  }

  async closeBlock(block: PublicKey): Promise<TxResult> {
    const b = await this.mustBlock(block);
    const usdc = await this.usdcMint();
    const pre = b.needsSweep ? [await this.sweepIx(b)] : [];
    const ix = await this.m
      .closeBlock()
      .accountsStrict({
        cranker: this.walletKey,
        config: this.pdas.config(),
        usdcMint: usdc,
        providerAuthority: b.providerAuthority,
        block,
        book: this.pdas.book(block),
        escrow: b.escrow,
        treasury: this.pdas.treasury(),
        tokenProgram: TOKEN_PROGRAM_ID,
        ...this.evt,
      })
      .instruction();
    return this.send([...pre, ix]);
  }
}

/** First 8 bytes of an event self-CPI's data: sha256("anchor:event")[..8], Anchor's `EVENT_IX_TAG_LE`. */
export const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

/** A decoded CUSP event: `name` is the event's IDL name (camelCase, e.g. `batchSettled`), `data` its fields. */
export interface CuspEvent {
  name: string;
  data: Record<string, unknown>;
}

function roleArg(role: RoleName): Raw {
  return { [role]: {} };
}

function policyArg(p: SignerPolicy): Raw {
  return { mode: { [p.mode]: {} }, maxSettlePerHour: bn(p.maxSettlePerHour), signerExpiresAt: bn(p.signerExpiresAt) };
}

function policyView(p: Raw): SignerPolicy {
  return { mode: Object.keys(p.mode)[0] as SignerPolicy["mode"], maxSettlePerHour: big(p.maxSettlePerHour), signerExpiresAt: num(p.signerExpiresAt) };
}

/**
 * One ed25519 precompile instruction verifying several signatures, entry `i` for voucher `i`, with every offset
 * pointing into this instruction (index `0xffff`), which is what `settle_batch` requires.
 */
export function ed25519Multi(entries: { publicKey: Uint8Array; message: Uint8Array; signature: Uint8Array }[]): TransactionInstruction {
  const n = entries.length;
  const header = 2 + 14 * n;
  const body: number[] = [];
  const offsets: number[] = [];
  const u16 = (x: number) => [x & 0xff, (x >> 8) & 0xff];
  for (const e of entries) {
    const pk = header + body.length;
    body.push(...e.publicKey);
    const sig = header + body.length;
    body.push(...e.signature);
    const msg = header + body.length;
    body.push(...e.message);
    offsets.push(...u16(sig), ...u16(0xffff), ...u16(pk), ...u16(0xffff), ...u16(msg), ...u16(e.message.length), ...u16(0xffff));
  }
  return new TransactionInstruction({ programId: Ed25519Program.programId, keys: [], data: Buffer.from([n, 0, ...offsets, ...body]) });
}
