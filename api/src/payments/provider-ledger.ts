/**
 * `ProviderLedger`: the leg-2 state machine for one provider (docs/spec.md section 7; report section 3.5). CUSP owes
 * each provider its share (usage × offer price) for every response that passed the deterministic checks, and pays
 * it through a Foundation channel CUSP funds: payer = CUSP treasury, payee = the provider authority (100%),
 * `authorized_signer` = CUSP's router key, grace 24 h. After each credit the router key signs the provider's next
 * cumulative voucher, and the provider settles and distributes it whenever it likes (both permissionless).
 *
 * Bounds, each covered by a test:
 * - a voucher never exceeds the channel's deposit, and the deposit never exceeds `maxDepositMicro`, so a leaked
 *   router key can sign away at most the sum of leg-2 deposits;
 * - a credit is idempotent by requestId, and a withheld request (failed check) is never credited;
 * - what is owed beyond the deposit is kept and paid by the next voucher after a top-up;
 * - a clawback (a verifier recount of a credited request) takes back only what no voucher covers yet, and carries
 *   the rest as a debt that the provider's next credits pay first: a signed voucher is never undone.
 */
import { publicKeyOf, type Ed25519Seed } from "@cusp/sdk/receipt-v1";
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

import { formatUsdc, MICRO_PER_USDC } from "./money";
import { Mutex, useNonceIn, type PaymentStorage } from "./storage";
import type { ChannelVoucher } from "./types";
import { signChannelVoucher } from "./voucher";

export type Leg2Status = "open" | "closing" | "closed";

export interface LedgerConfig {
  /** CUSP's router key: the `authorized_signer` of every leg-2 channel. */
  routerKey: Ed25519Seed;
  /** The largest deposit a leg-2 channel may hold. Default 20 USDC of test value. */
  maxDepositMicro?: bigint;
  /** Top up when the unpaid headroom (deposit − signed) falls under this. Default 2 USDC. */
  lowWaterMicro?: bigint;
  now?: () => number;
}

export const DEFAULT_LEG2_MAX_DEPOSIT_MICRO = 20n * MICRO_PER_USDC;
export const DEFAULT_LEG2_LOW_WATER_MICRO = 2n * MICRO_PER_USDC;

export interface Leg2ChannelInfo {
  address: string;
  depositMicro: string;
  settledMicro?: string;
  status?: Leg2Status;
  /** The channel's mint (the provider's payout mint when it opened). */
  mint?: string;
}

interface StoredLeg2 {
  address: string;
  deposit: string;
  settled: string;
  status: Leg2Status;
  mint?: string;
}

interface StoredLedger {
  v: 1;
  provider: string;
  channel: StoredLeg2 | null;
  /** Everything credited, ever. */
  owed: string;
  /** What earlier, now closed channels paid out (their final settled amounts). */
  paidClosed: string;
  /** Cumulative of the last voucher signed on the current channel. */
  signed: string;
  last: ChannelVoucher | null;
  withheld: string;
  credits: number;
  withholds: number;
  /** Taken back from credited requests by verifier recounts, ever. */
  clawed?: string;
  /** The part of those clawbacks a voucher already covered: future credits pay it first. */
  debt?: string;
  clawbacks?: number;
}

export interface LedgerSnapshot {
  provider: string;
  owedMicro: string;
  /** Credited but not yet covered by a voucher (waiting for a channel or a top-up). */
  unvoucheredMicro: string;
  withheldMicro: string;
  credits: number;
  withholds: number;
  clawedBackMicro: string;
  debtMicro: string;
  channel: null | { address: string; status: Leg2Status; depositMicro: string; settledMicro: string; signedMicro: string; headroomMicro: string; mint?: string };
  last: ChannelVoucher | null;
}

export interface TopUpPlan {
  provider: string;
  channel: string | null;
  /** Open a channel with this deposit (no channel yet, or the last one closed). */
  openDepositMicro: string;
  /** Add this much to the open channel. */
  topUpMicro: string;
}

const big = (s: string) => BigInt(s);
const STATE = "state";
const CREDIT = "cr:";
const WITHHELD = "wh:";
const CLAWBACK = "cb:";
const NONCE = "nonce:";

export class ProviderLedgerCore {
  private readonly lock = new Mutex();
  private readonly storage: PaymentStorage;
  private readonly cfg: LedgerConfig;
  private readonly maxDeposit: bigint;
  private readonly lowWater: bigint;

  constructor(storage: PaymentStorage, cfg: LedgerConfig) {
    this.storage = storage;
    this.cfg = cfg;
    this.maxDeposit = cfg.maxDepositMicro ?? DEFAULT_LEG2_MAX_DEPOSIT_MICRO;
    this.lowWater = cfg.lowWaterMicro ?? DEFAULT_LEG2_LOW_WATER_MICRO;
  }

  get routerSigner(): string {
    return publicKeyOf(this.cfg.routerKey);
  }

  ensure(provider: string): Promise<void> {
    return this.lock.run(async () => {
      if (await this.storage.get(STATE)) return;
      await this.storage.put<StoredLedger>(STATE, { v: 1, provider, channel: null, owed: "0", paidClosed: "0", signed: "0", last: null, withheld: "0", credits: 0, withholds: 0 });
    });
  }

  /**
   * Attach the provider's leg-2 channel after CUSP opened it, or refresh it after a top-up or a chain sync. Refuses
   * a deposit above the cap. Returns a voucher when the new headroom covers credits that were waiting.
   */
  attachChannel(info: Leg2ChannelInfo): Promise<{ ok: true; voucher: VoucherFrame | null } | { ok: false; reason: string }> {
    const deposit = big(info.depositMicro);
    return this.lock.run(async (): Promise<{ ok: true; voucher: VoucherFrame | null } | { ok: false; reason: string }> => {
      const s = await this.state();
      if (deposit > this.maxDeposit) return { ok: false, reason: `leg-2 deposit ${formatUsdc(deposit)} is above the ${formatUsdc(this.maxDeposit)} test USDC cap (router-key exposure bound)` };
      const cur = s.channel;
      if (cur && cur.address === info.address) {
        if (deposit < big(cur.deposit)) return { ok: false, reason: "a channel's deposit never goes down while it is open" };
        cur.deposit = deposit.toString();
        if (info.settledMicro !== undefined) cur.settled = info.settledMicro;
        cur.status = info.status ?? cur.status;
        if (info.mint) cur.mint = info.mint;
      } else {
        if (cur && cur.status !== "closed") return { ok: false, reason: `provider already has leg-2 channel ${cur.address}; close it first` };
        if (cur) s.paidClosed = (big(s.paidClosed) + big(cur.settled)).toString();
        s.channel = { address: info.address, deposit: deposit.toString(), settled: info.settledMicro ?? "0", status: info.status ?? "open", ...(info.mint ? { mint: info.mint } : {}) };
        s.signed = "0";
        s.last = null;
      }
      const voucher = this.signUpTo(s);
      await this.storage.put(STATE, s);
      return { ok: true, voucher };
    });
  }

  /** The channel's state from chain: `Closing` (CUSP or the provider asked to close) or gone. Stops new vouchers. */
  markChannel(status: Leg2Status, settledMicro?: string): Promise<void> {
    return this.lock.run(async () => {
      const s = await this.state();
      if (!s.channel) return;
      s.channel.status = status;
      if (settledMicro !== undefined) s.channel.settled = big(settledMicro).toString();
      await this.storage.put(STATE, s);
    });
  }

  /**
   * Credit `amount` for a checked response and return the next voucher, or null when there is no open channel or no
   * headroom (the amount stays owed). Replaying a requestId returns the current voucher and changes nothing.
   */
  credit(requestId: string, amountMicro: string): Promise<{ voucher: VoucherFrame | null; replay: boolean; withheld: boolean }> {
    const amount = big(amountMicro);
    if (amount < 0n) throw new RangeError("credit must not be negative");
    return this.lock.run(async () => {
      const s = await this.state();
      if (await this.storage.get(WITHHELD + requestId)) return { voucher: null, replay: true, withheld: true };
      if (await this.storage.get(CREDIT + requestId)) return { voucher: s.last ? frame(s.last) : null, replay: true, withheld: false };
      // A clawback debt is paid first, out of this credit.
      const debt = big(s.debt ?? "0");
      const toDebt = amount < debt ? amount : debt;
      s.debt = (debt - toDebt).toString();
      s.owed = (big(s.owed) + amount - toDebt).toString();
      s.credits += 1;
      const voucher = this.signUpTo(s);
      // One write: a crash between the two would credit the request again on a retry.
      await this.storage.putAll({ [STATE]: s, [CREDIT + requestId]: amount.toString() });
      return { voucher, replay: false, withheld: false };
    });
  }

  /**
   * A response that failed a deterministic check: the provider is not paid for it, now or later. Idempotent, and a
   * no-op for a request already credited (the voucher is out; the verifier handles it as a fault instead).
   */
  withhold(requestId: string, amountMicro: string, reason: string): Promise<{ withheld: boolean }> {
    const amount = big(amountMicro);
    return this.lock.run(async () => {
      if (await this.storage.get(CREDIT + requestId)) return { withheld: false };
      if (await this.storage.get(WITHHELD + requestId)) return { withheld: true };
      const s = await this.state();
      s.withheld = (big(s.withheld) + amount).toString();
      s.withholds += 1;
      await this.storage.putAll({ [STATE]: s, [WITHHELD + requestId]: { amount: amount.toString(), reason, at: (this.cfg.now ?? Date.now)() } });
      return { withheld: true };
    });
  }

  /**
   * Take back (part of) a credited request after a verifier recount: at most what that request was credited. What no
   * voucher covers yet comes off what is owed; the rest becomes a debt the next credits pay. Idempotent by requestId;
   * a request that was never credited takes nothing (withhold it instead).
   */
  clawback(requestId: string, amountMicro: string, reason: string): Promise<{ clawedMicro: string; fromOwedMicro: string; debtMicro: string; replay: boolean }> {
    const asked = big(amountMicro);
    if (asked < 0n) throw new RangeError("clawback must not be negative");
    return this.lock.run(async () => {
      const prior = await this.storage.get<{ amount: string; fromOwed: string }>(CLAWBACK + requestId);
      if (prior) return { clawedMicro: prior.amount, fromOwedMicro: prior.fromOwed, debtMicro: (big(prior.amount) - big(prior.fromOwed)).toString(), replay: true };
      const credited = await this.storage.get<string>(CREDIT + requestId);
      if (!credited) return { clawedMicro: "0", fromOwedMicro: "0", debtMicro: "0", replay: false };
      const amount = asked < big(credited) ? asked : big(credited);
      const s = await this.state();
      const room = big(s.owed) - big(s.paidClosed) - big(s.signed);
      const fromOwed = room <= 0n ? 0n : amount < room ? amount : room;
      s.owed = (big(s.owed) - fromOwed).toString();
      s.debt = (big(s.debt ?? "0") + amount - fromOwed).toString();
      s.clawed = (big(s.clawed ?? "0") + amount).toString();
      s.clawbacks = (s.clawbacks ?? 0) + 1;
      await this.storage.putAll({ [STATE]: s, [CLAWBACK + requestId]: { amount: amount.toString(), fromOwed: fromOwed.toString(), reason, at: (this.cfg.now ?? Date.now)() } });
      return { clawedMicro: amount.toString(), fromOwedMicro: fromOwed.toString(), debtMicro: (amount - fromOwed).toString(), replay: false };
    });
  }

  /**
   * Single-use nonces for the provider's signed `GET /v1/node/vouchers`: false when seen within `ttlSecs`. Old
   * entries are swept as new ones arrive.
   */
  useNonce(signer: string, nonce: string, ttlSecs = 300): Promise<boolean> {
    return this.lock.run(() => useNonceIn(this.storage, NONCE, `${signer}:${nonce}`, (this.cfg.now ?? Date.now)(), ttlSecs * 1000));
  }

  /** The latest voucher, for `GET /v1/node/vouchers`. */
  latest(): Promise<VoucherFrame | null> {
    return this.lock.run(async () => {
      const s = await this.state();
      return s.last ? frame(s.last) : null;
    });
  }

  snapshot(): Promise<LedgerSnapshot> {
    return this.lock.run(async () => {
      const s = await this.state();
      const ch = s.channel;
      return {
        provider: s.provider,
        owedMicro: s.owed,
        unvoucheredMicro: (big(s.owed) - big(s.paidClosed) - big(s.signed)).toString(),
        withheldMicro: s.withheld,
        credits: s.credits,
        withholds: s.withholds,
        clawedBackMicro: s.clawed ?? "0",
        debtMicro: s.debt ?? "0",
        channel: ch
          ? { address: ch.address, status: ch.status, depositMicro: ch.deposit, settledMicro: ch.settled, signedMicro: s.signed, headroomMicro: (big(ch.deposit) - big(s.signed)).toString(), ...(ch.mint ? { mint: ch.mint } : {}) }
          : null,
        last: s.last,
      };
    });
  }

  /**
   * What the leg-2 cron should do: open a channel when there is none (or it closed) and the provider is owed
   * something, or top up when headroom is under the low-water mark. Never plans a deposit above the cap.
   */
  topUpPlan(targetHeadroomMicro?: string): Promise<TopUpPlan> {
    const target = targetHeadroomMicro === undefined ? this.lowWater * 2n : big(targetHeadroomMicro);
    const plan = (provider: string, channel: string | null, open: bigint, topUp: bigint): TopUpPlan => ({ provider, channel, openDepositMicro: open.toString(), topUpMicro: topUp.toString() });
    return this.lock.run(async () => {
      const s = await this.state();
      const waiting = big(s.owed) - big(s.paidClosed) - big(s.signed);
      const ch = s.channel;
      if (!ch || ch.status === "closed") {
        return plan(s.provider, null, waiting > 0n ? min(waiting + target, this.maxDeposit) : 0n, 0n);
      }
      if (ch.status !== "open") return plan(s.provider, ch.address, 0n, 0n);
      const deposit = big(ch.deposit);
      const headroom = deposit - big(s.signed);
      if (headroom - waiting >= this.lowWater) return plan(s.provider, ch.address, 0n, 0n);
      const wantDeposit = min(big(s.signed) + waiting + target, this.maxDeposit);
      return plan(s.provider, ch.address, 0n, wantDeposit > deposit ? wantDeposit - deposit : 0n);
    });
  }

  // ---------------------------------------------------------------- internals

  private async state(): Promise<StoredLedger> {
    const s = await this.storage.get<StoredLedger>(STATE);
    if (!s) throw new Error("ProviderLedger used before ensure()");
    return s;
  }

  /** Sign the next cumulative voucher, as far as the deposit allows. */
  private signUpTo(s: StoredLedger): VoucherFrame | null {
    const ch = s.channel;
    if (!ch || ch.status !== "open") return null;
    const dueOnThisChannel = big(s.owed) - big(s.paidClosed);
    const target = min(dueOnThisChannel, big(ch.deposit));
    if (target <= big(s.signed)) return null;
    const v = signChannelVoucher(this.cfg.routerKey, ch.address, target);
    s.signed = target.toString();
    s.last = v;
    return frame(v);
  }
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

function frame(v: ChannelVoucher): VoucherFrame {
  return { t: "voucher", channel: v.channel, cumulative: v.cumulative, expiresAt: v.expiresAt, signer: v.signer, signature: v.signature };
}
