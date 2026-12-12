/**
 * The spot settler for Foundation payment channels.
 *
 * It keeps the highest voucher per admitted channel and watches the channel accounts. Three things can happen:
 * - the unsettled amount passes a threshold, or the oldest unsettled voucher passes a time ceiling: it calls the
 *   permissionless `settle`, which only advances the watermark (money moves at `distribute`);
 * - the payer calls `requestClose` (status CLOSING): the grace clock is running and, after it, anyone can `seal` and
 *   the payer can withdraw everything not yet settled. The settler raises an alert and immediately sends
 *   `settleAndSeal` with its best voucher, then `distribute`;
 * - someone else sealed the channel: it sends `distribute`.
 *
 * `settleAndSeal` must be signed by the payee. Who the payee is, is the open K1 decision, so signing goes through the
 * `PayeeSigner` seam: a key (K1 a or c) signs directly; a clearing PDA (K1 b) would sign through a CPI from CUSP's
 * own program, which is not built yet (P-12).
 */
import { Connection, PublicKey, type Keypair } from "@cusp/sdk";
import {
  ComputeBudgetProgram,
  decodePcChannel,
  distributeIx,
  PAYMENT_CHANNELS_PROGRAM_ID,
  PcChannelStatus,
  settleAndSealIxs,
  settleIxs,
  Transaction,
  verifyPcVoucher,
  type PcChannel,
  type PcVoucher,
  type SplitEntry,
} from "@cusp/sdk/payment-channels";

export interface PayeeSigner {
  publicKey: PublicKey;
  /** Sign as the payee. The settler adds the fee payer's signature itself. */
  signTransaction(tx: Transaction): Promise<Transaction>;
}

export interface FeePayer {
  publicKey: PublicKey;
  signTransaction(tx: Transaction): Promise<Transaction>;
}

export type SettlerEventKind =
  | "voucher_rejected"
  | "settled"
  | "close_requested"
  | "sealed_with_voucher"
  | "sealed_without_voucher"
  | "distributed"
  | "lost_vouchers"
  | "error";

export interface SettlerEvent {
  at: number;
  kind: SettlerEventKind;
  channel: string;
  detail: Record<string, unknown>;
}

export interface SettlerOptions {
  /** Settle once vouchered − settled reaches this many base units. */
  settleAtUnsettled: bigint;
  /** ...or once the oldest unsettled voucher is this old. */
  maxUnsettledAgeMs: number;
  /** `distribute` needs the treasury owner the deployed program was built with. */
  treasuryOwner: PublicKey;
  programId?: PublicKey;
  now?: () => number;
}

interface Tracked {
  channel: PublicKey;
  /** The splits preimage the channel committed to at open; `distribute` must repeat it. Empty for no splits. */
  splits: SplitEntry[];
  best: PcVoucher | null;
  firstUnsettledAt: number | null;
  closeSeenAt: number | null;
  done: boolean;
}

export class SpotSettler {
  readonly events: SettlerEvent[] = [];
  private readonly tracked = new Map<string, Tracked>();
  private readonly now: () => number;
  private readonly programId: PublicKey;

  constructor(
    private readonly connection: Connection,
    private readonly payee: PayeeSigner,
    private readonly feePayer: FeePayer,
    private readonly opts: SettlerOptions,
  ) {
    this.now = opts.now ?? Date.now;
    this.programId = opts.programId ?? PAYMENT_CHANNELS_PROGRAM_ID;
  }

  /** Watch a channel. Pass the splits preimage it committed to (admission checked it), or nothing for none. */
  track(channel: PublicKey, splits: SplitEntry[] = []): void {
    const k = channel.toBase58();
    if (!this.tracked.has(k)) this.tracked.set(k, { channel, splits, best: null, firstUnsettledAt: null, closeSeenAt: null, done: false });
  }

  /** Whether the settler has finished with a channel (distributed or gone). */
  isDone(channel: PublicKey): boolean {
    return this.tracked.get(channel.toBase58())?.done ?? false;
  }

  /**
   * Cooperative close now, in one transaction: `settleAndSeal` with the best voucher held (if it advances the
   * watermark), then `distribute`. Used for an x402 `upto` claim, where the request's channel is closed before the
   * response goes out, and for an MPP `close`. Returns the signature of the transaction that ran `distribute`.
   */
  async closeNow(channel: PublicKey): Promise<{ signature: string; settled: bigint }> {
    const t = this.tracked.get(channel.toBase58());
    if (!t) throw new Error("channel not tracked");
    const info = await this.connection.getAccountInfo(channel, "confirmed");
    if (!info) throw new Error("channel account not found");
    const ch = decodePcChannel(info.data);
    if (ch.status !== PcChannelStatus.Open && ch.status !== PcChannelStatus.Closing) throw new Error(`channel is ${PcChannelStatus[ch.status]}, not OPEN or CLOSING`);
    const best = t.best && BigInt(t.best.cumulative) > ch.settled ? t.best : null;
    const ixs = [
      ...settleAndSealIxs(channel, this.payee.publicKey, best, this.programId),
      distributeIx({ channel, state: ch, splits: t.splits, treasuryOwner: this.opts.treasuryOwner, programId: this.programId }),
    ];
    const signature = await this.send(ixs, [this.payee]);
    t.done = true;
    const settled = best ? BigInt(best.cumulative) : ch.settled;
    this.emit(best ? "sealed_with_voucher" : "sealed_without_voucher", channel.toBase58(), { cumulative: settled.toString(), signature, cooperative: true });
    this.emit("distributed", channel.toBase58(), { signature });
    return { signature, settled };
  }

  /** The highest voucher held for a channel, if any. */
  bestVoucher(channel: PublicKey): PcVoucher | null {
    return this.tracked.get(channel.toBase58())?.best ?? null;
  }

  /**
   * Record a voucher received with a request. Returns false (and logs why) unless it is validly signed by the
   * channel's signer, for this channel, and higher than the best one held.
   */
  offerVoucher(v: PcVoucher, state: Pick<PcChannel, "authorizedSigner" | "deposit">): boolean {
    const t = this.tracked.get(v.channel);
    const reject = (why: string) => {
      this.emit("voucher_rejected", v.channel, { why, cumulative: v.cumulative });
      return false;
    };
    if (!t) return reject("channel not admitted");
    if (v.signer !== state.authorizedSigner.toBase58()) return reject("signer is not the channel's authorized signer");
    if (!verifyPcVoucher(v)) return reject("bad signature");
    if (BigInt(v.cumulative) > state.deposit) return reject("over deposit");
    if (v.expiresAt !== "0" && BigInt(v.expiresAt) * 1000n <= BigInt(this.now())) return reject("expired");
    if (t.best && BigInt(v.cumulative) <= BigInt(t.best.cumulative)) return reject("not above the best voucher held");
    t.best = v;
    t.firstUnsettledAt ??= this.now();
    return true;
  }

  /** One pass over every tracked channel. Safe to call on a timer. */
  async tick(): Promise<void> {
    for (const t of this.tracked.values()) {
      if (t.done) continue;
      try {
        await this.step(t);
      } catch (e) {
        this.emit("error", t.channel.toBase58(), { message: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  private async step(t: Tracked): Promise<void> {
    const info = await this.connection.getAccountInfo(t.channel, "confirmed");
    const key = t.channel.toBase58();
    if (!info) {
      t.done = true;
      return;
    }
    const ch = decodePcChannel(info.data);
    const best = t.best && BigInt(t.best.cumulative) > ch.settled ? t.best : null;

    switch (ch.status) {
      case PcChannelStatus.Open: {
        if (!best) {
          t.firstUnsettledAt = null;
          return;
        }
        const unsettled = BigInt(best.cumulative) - ch.settled;
        const age = t.firstUnsettledAt === null ? 0 : this.now() - t.firstUnsettledAt;
        if (unsettled >= this.opts.settleAtUnsettled || age >= this.opts.maxUnsettledAgeMs) {
          const sig = await this.send(settleIxs(best, this.programId), []);
          t.firstUnsettledAt = null;
          this.emit("settled", key, { cumulative: best.cumulative, previouslySettled: ch.settled.toString(), signature: sig });
        }
        return;
      }
      case PcChannelStatus.Closing: {
        t.closeSeenAt ??= this.now();
        const deadline = Number(ch.closureStartedAt) + ch.gracePeriod;
        this.emit("close_requested", key, {
          closureStartedAt: Number(ch.closureStartedAt),
          sealableAfter: deadline,
          unsettled: best ? (BigInt(best.cumulative) - ch.settled).toString() : "0",
        });
        const sig = await this.send(settleAndSealIxs(t.channel, this.payee.publicKey, best, this.programId), [this.payee]);
        this.emit(best ? "sealed_with_voucher" : "sealed_without_voucher", key, { cumulative: best?.cumulative ?? ch.settled.toString(), signature: sig });
        await this.distribute(t, ch);
        return;
      }
      case PcChannelStatus.Sealed: {
        if (best) this.emit("lost_vouchers", key, { settled: ch.settled.toString(), heldUpTo: best.cumulative, lost: (BigInt(best.cumulative) - ch.settled).toString() });
        await this.distribute(t, ch);
        return;
      }
      case PcChannelStatus.Distributed:
        t.done = true;
        return;
    }
  }

  private async distribute(t: Tracked, ch: PcChannel): Promise<void> {
    const sig = await this.send([distributeIx({ channel: t.channel, state: ch, splits: t.splits, treasuryOwner: this.opts.treasuryOwner, programId: this.programId })], []);
    t.done = true;
    this.emit("distributed", t.channel.toBase58(), { signature: sig });
  }

  private async send(ixs: Transaction["instructions"], cosigners: PayeeSigner[]): Promise<string> {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ...ixs);
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = this.feePayer.publicKey;
    let signed = tx;
    for (const c of cosigners) signed = await c.signTransaction(signed);
    signed = await this.feePayer.signTransaction(signed);
    const sig = await this.connection.sendRawTransaction(signed.serialize(), { skipPreflight: false });
    const res = await this.connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
    return sig;
  }

  private emit(kind: SettlerEventKind, channel: string, detail: Record<string, unknown>): void {
    this.events.push({ at: this.now(), kind, channel, detail });
  }
}

/** A payee or fee payer backed by an in-memory keypair: localnet, tests, or a KMS adapter's stand-in. */
export function keypairSigner(kp: Keypair): PayeeSigner & FeePayer {
  return {
    publicKey: kp.publicKey,
    async signTransaction(tx) {
      tx.partialSign(kp);
      return tx;
    },
  };
}
