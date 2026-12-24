/**
 * Leg 2: CUSP pays providers through channels it funds (docs/spec.md section 7, "Two legs").
 *
 *   payer = CUSP treasury, payee = the provider authority (100%, no splits), authorized signer = the router key,
 *   grace 86400 s, deposit bounded by LEG2_MAX_DEPOSIT_MICRO, mint = the provider's payout mint when it opens.
 *
 * The router key signs one cumulative voucher per checked response (ProviderLedger). The provider settles and
 * distributes its own vouchers whenever it likes, and closes with `settle_and_seal` (it is the payee). So a leaked
 * router key can take at most the open leg-2 deposits: the program refuses any voucher above a channel's deposit
 * (`VoucherOverDeposit`), and the operator never opens or tops up a channel above the cap.
 *
 * `Leg2Operator.tick()` is the cron step per provider: open a channel when credits wait and there is none, top up
 * when headroom runs low, and watch for the provider's close (sealed or distributed on chain), after which the next
 * channel carries whatever the provider had not settled.
 */
import { decodeChannel, distributeIx, openIx, PAYMENT_CHANNELS_PROGRAM, settleAndSealIxs, settleIxs, topUpIx, type PcChannel } from "./channels";
import { computeUnitLimitIx, createAtaIdempotentIx, sendAndConfirm, type Instruction, type SolanaRpc, type TxSigner } from "./solana";
import { DEFAULT_LEG2_MAX_DEPOSIT_MICRO, type Leg2ChannelInfo, type Leg2Status, type LedgerSnapshot, type TopUpPlan } from "./provider-ledger";
import { MemoryStorage, type PaymentStorage } from "./storage";
import type { ChannelVoucher } from "./types";
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

export const LEG2_GRACE_SECS = 86_400;
/** An `open` older than this can no longer land: its blockhash is valid for about 150 slots, a minute or so. */
export const OPEN_EXPIRES_MS = 5 * 60_000;
/** Passes in a row that must miss a channel before it counts as gone, so one bad RPC answer cannot reopen it. */
export const GONE_AFTER_MISSES = 3;

const OPENING = "opening:";
const MISSING = "missing:";
interface Opening {
  channel: string;
  deposit: string;
  at: number;
}

/** What the operator needs from the engine (CuspPaymentEngine implements it). */
export interface Leg2Ledger {
  providerLedger(provider: string): Promise<LedgerSnapshot>;
  providerTopUpPlan(provider: string): Promise<TopUpPlan>;
  attachProviderChannel(provider: string, info: Leg2ChannelInfo): Promise<VoucherFrame | null>;
  markProviderChannel(provider: string, status: Leg2Status, settledMicro?: bigint): Promise<void>;
}

export interface Leg2Config {
  rpc: SolanaRpc;
  /** Funds leg-2 channels and pays their rent; it gets the unspent deposit back at close. */
  treasury: TxSigner;
  /** Pays fees: the treasury, the lifecycle key or Kora. */
  feePayer: TxSigner;
  /** The router key's public key: every leg-2 channel's `authorized_signer`. */
  routerSigner: string;
  /** The default payout mint. */
  mint: string;
  /** The mints the treasury pays in (default just `mint`). */
  mints?: string[];
  /** The provider's chosen payout mint, if any; it takes effect from the provider's next channel. */
  payoutMint?: (provider: string) => Promise<string | null>;
  /** The deployed program's `TREASURY_OWNER`, for the `distribute` the operator sends after a provider seal. */
  treasuryOwner: string;
  /** Router-key exposure bound: no leg-2 channel is opened or topped up past this deposit. Default 20 USDC. */
  maxDepositMicro?: bigint;
  programId?: string;
  /** Remembers a channel being opened and how often one was missing. In production it must survive a restart. */
  store?: PaymentStorage;
  now?: () => number;
  /** Slot source for `open_slot` (defaults to the RPC). */
  slot?: () => Promise<bigint>;
  /**
   * Hands a voucher signed on an open or top-up (for usage served before the channel had room) to the provider's
   * connected nodes, so a quiet node does not wait for its next request. Best effort: `GET /v1/node/vouchers` remains.
   */
  deliver?: (provider: string, voucher: VoucherFrame) => Promise<void>;
}

export type Leg2EventKind = "opened" | "opening" | "missing" | "topped_up" | "provider_closed" | "distributed" | "error";

export interface Leg2Event {
  kind: Leg2EventKind;
  provider: string;
  channel: string | null;
  signature?: string;
  detail: Record<string, string | number | boolean | null>;
}

export class Leg2Operator {
  private readonly cfg: Leg2Config & { programId: string; maxDepositMicro: bigint };
  private readonly ledger: Leg2Ledger;
  private readonly store: PaymentStorage;
  private readonly now: () => number;
  private salt = BigInt(Date.now());

  constructor(ledger: Leg2Ledger, cfg: Leg2Config) {
    this.ledger = ledger;
    this.cfg = { ...cfg, programId: cfg.programId ?? PAYMENT_CHANNELS_PROGRAM, maxDepositMicro: cfg.maxDepositMicro ?? DEFAULT_LEG2_MAX_DEPOSIT_MICRO };
    this.store = cfg.store ?? new MemoryStorage();
    this.now = cfg.now ?? Date.now;
  }

  /** One pass for one provider. Safe to repeat: every step reads the chain and the ledger first. */
  async tick(provider: string): Promise<Leg2Event[]> {
    const events: Leg2Event[] = [];
    try {
      events.push(...(await this.watch(provider)));
      const plan = await this.ledger.providerTopUpPlan(provider);
      if (BigInt(plan.openDepositMicro) > 0n) events.push(await this.open(provider, BigInt(plan.openDepositMicro)));
      else if (plan.channel && BigInt(plan.topUpMicro) > 0n) events.push(await this.topUp(provider, plan.channel, BigInt(plan.topUpMicro)));
    } catch (e) {
      events.push({ kind: "error", provider, channel: null, detail: { message: e instanceof Error ? e.message : String(e) } });
    }
    return events;
  }

  /**
   * Close-watch: reflect the channel's chain state in the ledger. A provider's `settle_and_seal` leaves it sealed;
   * the operator then sends `distribute` (permissionless) so the treasury gets the unspent deposit back, and marks
   * the channel closed with its final `settled`, which the next channel's vouchers build on.
   */
  async watch(provider: string): Promise<Leg2Event[]> {
    const snap = await this.ledger.providerLedger(provider);
    const ch = snap.channel;
    if (!ch || ch.status === "closed") return [];
    const acct = await this.cfg.rpc.getAccountInfo(ch.address);
    if (!acct || acct.owner !== this.cfg.programId) {
      const misses = ((await this.store.get<number>(MISSING + ch.address)) ?? 0) + 1;
      if (misses < GONE_AFTER_MISSES) {
        await this.store.put(MISSING + ch.address, misses);
        return [{ kind: "missing", provider, channel: ch.address, detail: { misses } }];
      }
      // Its final `settled` can no longer be read. The provider holds a voucher for everything signed and may have
      // claimed it all, so all of it counts as paid: the next channel must not pay it a second time.
      await this.ledger.markProviderChannel(provider, "closed", BigInt(ch.signedMicro) > BigInt(ch.settledMicro) ? BigInt(ch.signedMicro) : BigInt(ch.settledMicro));
      await this.store.delete(MISSING + ch.address);
      return [{ kind: "provider_closed", provider, channel: ch.address, detail: { gone: true, assumed_settled: ch.signedMicro, last_seen_settled: ch.settledMicro } }];
    }
    await this.store.delete(MISSING + ch.address);
    const state = decodeChannel(acct.data);
    const events: Leg2Event[] = [];
    if (state.status === "open") {
      if (state.deposit > BigInt(ch.depositMicro) || state.settled !== BigInt(ch.settledMicro)) {
        await this.ledger.attachProviderChannel(provider, { address: ch.address, depositMicro: state.deposit.toString(), settledMicro: state.settled.toString(), status: "open", mint: state.mint });
      }
      return events;
    }
    if (state.status === "closing") {
      await this.ledger.markProviderChannel(provider, "closing", state.settled);
      return events;
    }
    if (state.status === "sealed") {
      const sig = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, [computeUnitLimitIx(100_000), distributeIx({ channel: ch.address, state, treasuryOwner: this.cfg.treasuryOwner, programId: this.cfg.programId })]);
      events.push({ kind: "distributed", provider, channel: ch.address, signature: sig, detail: { settled: state.settled.toString(), refunded: (state.deposit - state.settled).toString() } });
    }
    await this.ledger.markProviderChannel(provider, "closed", state.settled);
    events.unshift({ kind: "provider_closed", provider, channel: ch.address, detail: { status: state.status, settled: state.settled.toString(), unsettled: (BigInt(ch.signedMicro) - state.settled).toString() } });
    return events;
  }

  private async open(provider: string, deposit: bigint): Promise<Leg2Event> {
    if (deposit > this.cfg.maxDepositMicro) throw new Error(`leg-2 deposit ${deposit} is above the ${this.cfg.maxDepositMicro} cap`);
    // An earlier `open` whose confirmation was lost may still have landed. Adopt that channel instead of funding another.
    const before = await this.store.get<Opening>(OPENING + provider);
    if (before) {
      const acct = await this.cfg.rpc.getAccountInfo(before.channel);
      if (acct && acct.owner === this.cfg.programId) {
        const state = decodeChannel(acct.data);
        const voucher = await this.ledger.attachProviderChannel(provider, { address: before.channel, depositMicro: state.deposit.toString(), settledMicro: state.settled.toString(), status: "open", mint: state.mint });
        await this.store.delete(OPENING + provider);
        return { kind: "opened", provider, channel: before.channel, detail: { deposit: state.deposit.toString(), adopted: true, voucher: voucher?.cumulative ?? null } };
      }
      if (this.now() - before.at < OPEN_EXPIRES_MS) return { kind: "opening", provider, channel: before.channel, detail: { waiting: true } };
    }
    const mint = await this.mintFor(provider);
    const openSlot = this.cfg.slot ? await this.cfg.slot() : BigInt(await this.cfg.rpc.getSlot());
    const salt = this.salt++;
    const { ix, channel } = openIx({
      payer: this.cfg.treasury.publicKey,
      rentPayer: this.cfg.treasury.publicKey,
      payee: provider,
      mint,
      authorizedSigner: this.cfg.routerSigner,
      salt,
      openSlot,
      deposit,
      gracePeriod: LEG2_GRACE_SECS,
      splits: [],
      programId: this.cfg.programId,
    });
    // The provider's token account must exist for `distribute`; the treasury creates it if needed.
    const ixs: Instruction[] = [createAtaIdempotentIx(this.cfg.feePayer.publicKey, provider, mint), ix];
    await this.store.put<Opening>(OPENING + provider, { channel, deposit: deposit.toString(), at: this.now() });
    const signature = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, ixs, this.cosigners());
    const voucher = await this.ledger.attachProviderChannel(provider, { address: channel, depositMicro: deposit.toString(), settledMicro: "0", status: "open", mint });
    await this.store.delete(OPENING + provider);
    await this.push(provider, voucher);
    return { kind: "opened", provider, channel, signature, detail: { deposit: deposit.toString(), salt: salt.toString(), mint, voucher: voucher?.cumulative ?? null } };
  }

  private async topUp(provider: string, channel: string, amount: bigint): Promise<Leg2Event> {
    const current = await this.cfg.rpc.getAccountInfo(channel);
    if (!current) throw new Error(`leg-2 channel ${channel} not found`);
    const before = decodeChannel(current.data);
    if (before.deposit + amount > this.cfg.maxDepositMicro) throw new Error(`top-up would take ${channel} above the ${this.cfg.maxDepositMicro} cap`);
    // A top-up is in the channel's own mint, whatever the provider has chosen for its next channel.
    const signature = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, [topUpIx(channel, this.cfg.treasury.publicKey, before.mint, amount, undefined, this.cfg.programId)], this.cosigners());
    const acct = await this.cfg.rpc.getAccountInfo(channel);
    const state = decodeChannel(acct!.data);
    const voucher = await this.ledger.attachProviderChannel(provider, { address: channel, depositMicro: state.deposit.toString(), settledMicro: state.settled.toString(), status: "open", mint: state.mint });
    await this.push(provider, voucher);
    return { kind: "topped_up", provider, channel, signature, detail: { added: amount.toString(), deposit: state.deposit.toString(), voucher: voucher?.cumulative ?? null } };
  }

  /** The provider's payout mint when the treasury pays in it, else the default. */
  private async mintFor(provider: string): Promise<string> {
    const chosen = this.cfg.payoutMint ? await this.cfg.payoutMint(provider).catch(() => null) : null;
    return chosen && (this.cfg.mints ?? [this.cfg.mint]).includes(chosen) ? chosen : this.cfg.mint;
  }

  private async push(provider: string, voucher: VoucherFrame | null): Promise<void> {
    if (voucher && this.cfg.deliver) await this.cfg.deliver(provider, voucher).catch(() => undefined);
  }

  private cosigners(): TxSigner[] {
    return this.cfg.treasury.publicKey === this.cfg.feePayer.publicKey ? [] : [this.cfg.treasury];
  }
}

/**
 * What a provider node sends to claim its money (it is the payee; `settle` and `distribute` need no CUSP key):
 * `[ed25519, settle, distribute]`, or with `close`, `[ed25519, settle_and_seal, distribute]`, which also returns the
 * unspent deposit to the treasury and ends the channel.
 */
export function providerClaimIxs(voucher: ChannelVoucher | VoucherFrame, state: PcChannel, opts: { provider: string; treasuryOwner: string; close?: boolean; programId?: string }): Instruction[] {
  const programId = opts.programId ?? PAYMENT_CHANNELS_PROGRAM;
  const v: ChannelVoucher = { channel: voucher.channel, cumulative: voucher.cumulative, expiresAt: voucher.expiresAt, signer: voucher.signer, signature: voucher.signature };
  const ahead = BigInt(v.cumulative) > state.settled;
  const claim = opts.close ? settleAndSealIxs(v.channel, opts.provider, ahead ? v : null, programId) : ahead ? settleIxs(v, programId) : [];
  return [computeUnitLimitIx(200_000), ...claim, distributeIx({ channel: v.channel, state, treasuryOwner: opts.treasuryOwner, programId })];
}
