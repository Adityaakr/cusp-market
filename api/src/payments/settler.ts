/**
 * The leg-1 settler (docs/spec.md section 7, "Settlement"; ported from `gateway/src/spot/settler.ts` without
 * web3.js, so it runs on a Worker cron or a Durable Object alarm).
 *
 * Per tracked channel, from the account as it is on chain:
 * - OPEN with a held voucher above `settled`: once the unsettled value passes the threshold, or the oldest unsettled
 *   voucher passes the ceiling (15 minutes, well inside the 1-hour grace), it claims. Claims are packed 4 per
 *   transaction (`[ed25519, settle] × 4`), then `distribute` moves the settled money to the vault.
 * - CLOSING (the buyer called `request_close`): the grace clock runs and after it anyone can `seal`. The settler
 *   stops new requests on the channel, waits for those in flight to be billed (each ends within minutes, and never
 *   past the last 20 minutes of the grace), then answers with the payee-signed `settle_and_seal` carrying the best
 *   voucher, plus `distribute`, in one transaction.
 * - SEALED by someone else: `distribute`, and any voucher above `settled` is reported as lost.
 * - A one-request channel (x402 `upto`) still open two minutes after it was tracked, with nothing in flight: the
 *   request's own close did not land, so the settler closes it and the buyer gets the rest of the deposit back.
 * - DISTRIBUTED: the program keeps the account for 1500 slots after its open; then `reclaim` returns its rent.
 *
 * The lifecycle key is the leg-1 payee and signs `settle_and_seal`; it also pays the fees unless Kora takes over
 * through the `feePayer` seam. Rent goes back to whoever paid it at open.
 */
import { decodeChannel, distributeIx, OPEN_SLOT_WINDOW, PAYMENT_CHANNELS_PROGRAM, reclaimIx, settleAndSealIxs, settleIxs, type PcChannel, type PcStatus, type SplitEntry } from "./channels";
import { computeUnitLimitIx, MAX_TX_BYTES, sendAndConfirm, transactionSize, type Instruction, type SolanaRpc, type TxSigner } from "./solana";
import { Mutex, type PaymentStorage } from "./storage";
import type { ChannelVoucher } from "./types";

export interface SettlerConfig {
  rpc: SolanaRpc;
  /** CUSP's lifecycle key: the channels' payee, it signs `settle_and_seal`. */
  payee: TxSigner;
  /** Pays transaction fees: the lifecycle key, or Kora. */
  feePayer: TxSigner;
  /** The `TREASURY_OWNER` the deployed program was built with (`TREASURY_OWNER.devnet` / `.mainnet`). */
  treasuryOwner: string;
  /** Claim once vouchered − settled reaches this. Default 1 USDC. */
  settleAtMicro?: bigint;
  /** ...or once the oldest unsettled voucher is this old. Default 15 minutes. */
  maxUnsettledAgeMs?: number;
  /** Claims per transaction. Default 4 (the x402 batch-settlement packing for legacy transactions). */
  claimsPerTx?: number;
  programId?: string;
  now?: () => number;
}

export type SettlerEventKind = "settled" | "distributed" | "close_requested" | "sealed_with_voucher" | "sealed_without_voucher" | "lost_vouchers" | "reclaimed" | "error";

export interface SettlerEvent {
  at: number;
  kind: SettlerEventKind;
  channels: string[];
  signature?: string;
  detail: Record<string, string | number | boolean | null>;
}

interface Tracked {
  address: string;
  /** The `ChannelSession` holding its vouchers (`acct:…` or `chan:…`). */
  session: string;
  /** The splits preimage committed at open; `distribute` repeats it. */
  splits: SplitEntry[];
  firstUnsettledAt: number | null;
  done: boolean;
  /** Serves one request (x402 `upto`): it must not stay open once that request is over. */
  oneRequest?: boolean;
  trackedAt?: number;
  /** Closed, with its account still on chain: the slot it opened at, for `reclaim`. */
  reclaim?: { openSlot: string; rentPayer: string };
}

/** Where the settler reads vouchers and reports what landed on chain. The engine's sessions implement it. */
export interface VoucherSource {
  best(session: string): Promise<ChannelVoucher | null>;
  /** Requests being served on the session's channel and not billed yet. */
  inFlight?(session: string): Promise<number>;
  /** The chain moved: refresh the session's settled watermark and status. */
  update(session: string, channel: string, info: { settledMicro: string; status: "open" | "closing" | "closed"; depositMicro: string }): Promise<void>;
}

const CH = "ch:";
/** How long before a closing channel can be sealed by anyone the settler stops waiting for requests in flight. */
const CLOSE_MARGIN_SECS = 20 * 60;
const RECLAIMS_PER_TX = 15;
/** How long a one-request channel may stay open with nothing in flight before the settler closes it. */
const ONE_REQUEST_IDLE_MS = 2 * 60_000;

export class Settler {
  private readonly cfg: Required<Omit<SettlerConfig, "programId" | "now">> & { programId: string; now: () => number };
  private readonly storage: PaymentStorage;
  private readonly lock = new Mutex();

  constructor(storage: PaymentStorage, cfg: SettlerConfig) {
    this.storage = storage;
    this.cfg = {
      ...cfg,
      settleAtMicro: cfg.settleAtMicro ?? 1_000_000n,
      maxUnsettledAgeMs: cfg.maxUnsettledAgeMs ?? 15 * 60_000,
      claimsPerTx: cfg.claimsPerTx ?? 4,
      programId: cfg.programId ?? PAYMENT_CHANNELS_PROGRAM,
      now: cfg.now ?? Date.now,
    };
  }

  /** Watch a channel the gateway admitted. */
  track(address: string, session: string, splits: SplitEntry[], opts: { oneRequest?: boolean } = {}): Promise<void> {
    return this.lock.run(async () => {
      const known = await this.storage.get<Tracked>(CH + address);
      if (known && (!opts.oneRequest || known.oneRequest)) return;
      const t: Tracked = known ?? { address, session, splits, firstUnsettledAt: null, done: false };
      await this.storage.put<Tracked>(CH + address, opts.oneRequest ? { ...t, oneRequest: true, trackedAt: this.cfg.now() } : t);
    });
  }

  async tracked(): Promise<Tracked[]> {
    return [...(await this.storage.list<Tracked>({ prefix: CH })).values()];
  }

  /** One pass over every channel. Safe to run on a timer; returns what it did. */
  tick(source: VoucherSource): Promise<SettlerEvent[]> {
    return this.lock.run(async () => {
      const events: SettlerEvent[] = [];
      const all = await this.tracked();
      const closed = all.filter((t) => t.done && t.reclaim);
      if (closed.length) events.push(...(await this.reclaim(closed)));
      const live = all.filter((t) => !t.done);
      if (!live.length) return events;
      const accounts = await this.cfg.rpc.getMultipleAccounts(live.map((t) => t.address));
      const claims: { t: Tracked; ch: PcChannel; v: ChannelVoucher }[] = [];
      for (const [i, t] of live.entries()) {
        const acct = accounts[i];
        try {
          if (!acct || acct.owner !== this.cfg.programId) {
            // Tracked just before its open was sent: give that time to land.
            if (t.oneRequest && this.cfg.now() - (t.trackedAt ?? 0) < ONE_REQUEST_IDLE_MS) continue;
            await this.finish(t);
            await source.update(t.session, t.address, { settledMicro: "0", status: "closed", depositMicro: "0" });
            continue;
          }
          const ch = decodeChannel(acct.data);
          const best = await source.best(t.session);
          const ahead = best && BigInt(best.cumulative) > ch.settled ? best : null;
          if (ch.status === "open") {
            if (t.oneRequest && this.cfg.now() - (t.trackedAt ?? 0) >= ONE_REQUEST_IDLE_MS && !((await source.inFlight?.(t.session)) ?? 0)) {
              events.push(...(await this.sealAndDistribute(t, ch, ahead, source, true)));
              continue;
            }
            if (!ahead) {
              if (t.firstUnsettledAt !== null) {
                t.firstUnsettledAt = null;
                await this.storage.put(CH + t.address, t);
              }
              continue;
            }
            if (t.firstUnsettledAt === null) {
              t.firstUnsettledAt = this.cfg.now();
              await this.storage.put(CH + t.address, t);
            }
            const unsettled = BigInt(ahead.cumulative) - ch.settled;
            if (unsettled >= this.cfg.settleAtMicro || this.cfg.now() - t.firstUnsettledAt >= this.cfg.maxUnsettledAgeMs) claims.push({ t, ch, v: ahead });
          } else if (ch.status === "closing") {
            const sealableAfter = Number(ch.closureStartedAt) + ch.gracePeriod;
            await source.update(t.session, t.address, { settledMicro: ch.settled.toString(), status: "closing", depositMicro: ch.deposit.toString() });
            const inFlight = (await source.inFlight?.(t.session)) ?? 0;
            if (inFlight > 0 && this.cfg.now() / 1000 < sealableAfter - CLOSE_MARGIN_SECS) {
              events.push(this.event("close_requested", [t.address], { sealableAfter, inFlight }));
              continue;
            }
            events.push(this.event("close_requested", [t.address], { closureStartedAt: Number(ch.closureStartedAt), sealableAfter, unsettled: ahead ? (BigInt(ahead.cumulative) - ch.settled).toString() : "0" }));
            events.push(...(await this.sealAndDistribute(t, ch, ahead, source, false)));
          } else if (ch.status === "sealed") {
            if (ahead) events.push(this.event("lost_vouchers", [t.address], { settled: ch.settled.toString(), heldUpTo: ahead.cumulative }));
            events.push(...(await this.distribute([{ t, ch }], source, "closed")));
          } else {
            await this.finish(t, ch);
            await source.update(t.session, t.address, { settledMicro: ch.settled.toString(), status: "closed", depositMicro: ch.deposit.toString() });
          }
        } catch (e) {
          events.push(this.event("error", [t.address], { message: e instanceof Error ? e.message : String(e) }));
        }
      }
      for (let i = 0; i < claims.length; i += this.cfg.claimsPerTx) {
        const batch = claims.slice(i, i + this.cfg.claimsPerTx);
        try {
          events.push(...(await this.claim(batch, source)));
        } catch (e) {
          events.push(this.event("error", batch.map((c) => c.t.address), { message: e instanceof Error ? e.message : String(e), phase: "settle" }));
        }
      }
      return events;
    });
  }

  /**
   * Cooperative close now: `settle_and_seal` with the best voucher (if it is above `settled`), then `distribute`,
   * in one transaction. For a buyer who asks CUSP to close (`POST /v1/account/channel/close`).
   */
  closeNow(address: string, source: VoucherSource): Promise<SettlerEvent[]> {
    return this.lock.run(async () => {
      const t = await this.storage.get<Tracked>(CH + address);
      if (!t) throw new Error(`channel ${address} is not tracked`);
      const acct = await this.cfg.rpc.getAccountInfo(address);
      if (!acct) throw new Error(`channel ${address} not found`);
      const ch = decodeChannel(acct.data);
      if (ch.status !== "open" && ch.status !== "closing") throw new Error(`channel is ${ch.status}`);
      const best = await source.best(t.session);
      return this.sealAndDistribute(t, ch, best && BigInt(best.cumulative) > ch.settled ? best : null, source, true);
    });
  }

  private async claim(batch: { t: Tracked; ch: PcChannel; v: ChannelVoucher }[], source: VoucherSource): Promise<SettlerEvent[]> {
    const ixs: Instruction[] = [computeUnitLimitIx(60_000 * batch.length), ...batch.flatMap((c) => settleIxs(c.v, this.cfg.programId))];
    const signature = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, ixs);
    const events: SettlerEvent[] = [this.event("settled", batch.map((c) => c.t.address), { count: batch.length, total: batch.reduce((n, c) => n + (BigInt(c.v.cumulative) - c.ch.settled), 0n).toString() }, signature)];
    for (const c of batch) {
      c.t.firstUnsettledAt = null;
      await this.storage.put(CH + c.t.address, c.t);
      c.ch.settled = BigInt(c.v.cumulative);
      await source.update(c.t.session, c.t.address, { settledMicro: c.v.cumulative, status: "open", depositMicro: c.ch.deposit.toString() });
    }
    events.push(...(await this.distribute(batch.map((c) => ({ t: c.t, ch: c.ch })), source, "open")));
    return events;
  }

  /** `distribute` for each channel, packed into as few transactions as fit. */
  private async distribute(items: { t: Tracked; ch: PcChannel }[], source: VoucherSource, status: "open" | "closed"): Promise<SettlerEvent[]> {
    const events: SettlerEvent[] = [];
    let pending: { t: Tracked; ch: PcChannel; ix: Instruction }[] = [];
    const flush = async () => {
      if (!pending.length) return;
      const group = pending;
      pending = [];
      const sig = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, [computeUnitLimitIx(80_000 * group.length), ...group.map((g) => g.ix)]);
      events.push(this.event("distributed", group.map((g) => g.t.address), { count: group.length }, sig));
      if (status === "closed") {
        for (const g of group) await this.finish(g.t, g.ch);
      }
    };
    for (const { t, ch } of items) {
      const ix = distributeIx({ channel: t.address, state: ch, splits: t.splits, treasuryOwner: this.cfg.treasuryOwner, programId: this.cfg.programId });
      const next = [...pending.map((p) => p.ix), ix];
      if (pending.length && transactionSize(this.cfg.feePayer.publicKey, [computeUnitLimitIx(1), ...next]) > MAX_TX_BYTES) await flush();
      pending.push({ t, ch, ix });
      if (status === "closed") await source.update(t.session, t.address, { settledMicro: ch.settled.toString(), status: "closed", depositMicro: ch.deposit.toString() });
    }
    await flush();
    return events;
  }

  private async sealAndDistribute(t: Tracked, ch: PcChannel, voucher: ChannelVoucher | null, source: VoucherSource, cooperative: boolean): Promise<SettlerEvent[]> {
    const settled = voucher ? BigInt(voucher.cumulative) : ch.settled;
    const ixs: Instruction[] = [
      computeUnitLimitIx(200_000),
      ...settleAndSealIxs(t.address, this.cfg.payee.publicKey, voucher, this.cfg.programId),
      distributeIx({ channel: t.address, state: ch, splits: t.splits, treasuryOwner: this.cfg.treasuryOwner, programId: this.cfg.programId }),
    ];
    const cosigners = this.cfg.payee.publicKey === this.cfg.feePayer.publicKey ? [] : [this.cfg.payee];
    const signature = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, ixs, cosigners);
    t.firstUnsettledAt = null;
    await this.finish(t, ch);
    await source.update(t.session, t.address, { settledMicro: settled.toString(), status: "closed", depositMicro: ch.deposit.toString() });
    return [
      this.event(voucher ? "sealed_with_voucher" : "sealed_without_voucher", [t.address], { settled: settled.toString(), cooperative }, signature),
      this.event("distributed", [t.address], { count: 1, final: true }, signature),
    ];
  }

  /** The channel is over. With its account still on chain (`ch`), its rent is reclaimed later. */
  private async finish(t: Tracked, ch?: PcChannel): Promise<void> {
    t.done = true;
    // CUSP's fee payer funds the rent of the channels it co-signs; anyone else's rent is theirs to reclaim.
    if (ch && ch.rentPayer === this.cfg.feePayer.publicKey) t.reclaim = { openSlot: ch.openSlot.toString(), rentPayer: ch.rentPayer };
    else delete t.reclaim;
    // One record per request would only pile up.
    if (t.oneRequest && !t.reclaim) await this.storage.delete(CH + t.address);
    else await this.storage.put(CH + t.address, t);
  }

  /** `reclaim` for closed channels whose open slot has left the window. Rent only: no payment depends on it. */
  private async reclaim(closed: Tracked[]): Promise<SettlerEvent[]> {
    try {
      const slot = BigInt(await this.cfg.rpc.getSlot());
      const due = closed.filter((t) => slot > BigInt(t.reclaim!.openSlot) + OPEN_SLOT_WINDOW).slice(0, 100);
      if (!due.length) return [];
      const accounts = await this.cfg.rpc.getMultipleAccounts(due.map((t) => t.address));
      const left: Tracked[] = [];
      for (const [i, t] of due.entries()) {
        const acct = accounts[i];
        if (!acct || acct.owner !== this.cfg.programId) await this.finish(t);
        else if (decodeChannel(acct.data).status === "distributed") left.push(t);
      }
      const events: SettlerEvent[] = [];
      for (let i = 0; i < left.length; i += RECLAIMS_PER_TX) {
        const group = left.slice(i, i + RECLAIMS_PER_TX);
        const sig = await sendAndConfirm(this.cfg.rpc, this.cfg.feePayer, [computeUnitLimitIx(20_000 * group.length), ...group.map((t) => reclaimIx(t.address, t.reclaim!.rentPayer, this.cfg.programId))]);
        for (const t of group) await this.finish(t);
        events.push(this.event("reclaimed", group.map((t) => t.address), { count: group.length }, sig));
      }
      return events;
    } catch (e) {
      return [this.event("error", closed.map((t) => t.address), { message: e instanceof Error ? e.message : String(e), phase: "reclaim" })];
    }
  }

  private event(kind: SettlerEventKind, channels: string[], detail: SettlerEvent["detail"], signature?: string): SettlerEvent {
    return { at: this.cfg.now(), kind, channels, detail, ...(signature ? { signature } : {}) };
  }
}

/** Status mapping for sessions: the program's four states onto the session's three. */
export function sessionStatus(s: PcStatus): "open" | "closing" | "closed" {
  return s === "open" ? "open" : s === "closing" ? "closing" : "closed";
}
