/**
 * `ChannelSession`: the leg-1 state machine for one payer (docs/spec.md section 7; report section 3.5). One instance
 * holds either an account (its starter credits, then its operator-mode channel) or one session-mode channel. In
 * production it lives in the `AccountLedger` Durable Object (`ledger.ts`), so every request on it is serialised;
 * here it runs on any `PaymentStorage` behind a mutex, so it unit-tests without Workers.
 *
 * Invariants, each covered by a test:
 * - available = cap − spent − (live holds), and a hold is refused when it would go below zero, so concurrent
 *   requests can never overspend the credits, the deposit or what a session buyer signed;
 * - every operation is idempotent by requestId: a second hold returns the first, a replayed capture changes nothing,
 *   a release after a capture is a no-op;
 * - capture bills at most the hold; release bills nothing; a hold past its TTL can no longer be captured, because its
 *   amount may already back another request;
 * - daily caps (account and API key) count live holds too, so parallel requests cannot pass them together;
 * - a key the owner paused, revoked or stopped (`setKeyState`) gets no hold from the moment it is set, and a key's
 *   rate limit counts the holds taken in the last minute;
 * - an allowance covers a request only while it runs and only up to what is left with its live holds counted, so
 *   parallel requests cannot pass it together; it never lifts a cap;
 * - in operator mode CUSP's operator key signs a cumulative voucher equal to `spent`, never above the deposit;
 * - in session mode the gateway spends only up to the highest voucher the buyer signed, and a new voucher is
 *   accepted only when it verifies against the channel's signer and does not go backwards.
 */
import type { Ed25519Seed } from "@cusp/sdk/receipt-v1";

import { formatUsdc, MICRO_PER_USDC } from "./money";
import { Mutex, type PaymentStorage, useNonceIn } from "./storage";
import type { BalanceView, Capture, ChannelVoucher, Hold, HoldResult, PaymentMode, QuoteResult, KeyAllowance, KeySpend, KeyState, SpendCaps } from "./types";
import { checkChannelVoucher, signChannelVoucher } from "./voucher";

export type ChannelKind = "operator" | "session";
export type ChannelStatus = "open" | "closing" | "closed";

export interface SessionConfig {
  /** Signs operator-mode vouchers. Required for operator channels. */
  operatorKey?: Ed25519Seed;
  /** The largest deposit an operator-mode channel may hold, because CUSP's key can sign all of it. Default 5 USDC. */
  operatorDepositCapMicro?: bigint;
  /** A hold not captured or released within this many ms stops counting against the balance. Default 15 min. */
  holdTtlMs?: number;
  now?: () => number;
}

export const DEFAULT_OPERATOR_DEPOSIT_CAP_MICRO = 5n * MICRO_PER_USDC;
export const DEFAULT_HOLD_TTL_MS = 15 * 60_000;

/** What the gateway learned about a channel from chain and admission. Money as decimal strings (RPC-safe). */
export interface ChannelInfo {
  address: string;
  kind: ChannelKind;
  /** The channel's `authorized_signer`: CUSP's operator key (operator) or the buyer's session key (session). */
  signer: string;
  depositMicro: string;
  /** The on-chain `settled` watermark. */
  settledMicro?: string;
  status?: ChannelStatus;
  /**
   * Session mode: how far CUSP serves ahead of the buyer's vouchers. 0 (the default) is prepay: every hold must be
   * covered by a voucher already held (x402 `batch-settlement` and MPP client mode). A positive credit is receipt
   * before voucher: the buyer signs each voucher for exactly what was billed after checking the receipt, and CUSP
   * extends at most this much for the request in flight.
   */
  creditMicro?: string;
  /** The channel's on-chain payer (MPP sessions check the bearer proof against it). */
  payer?: string;
}

interface StoredChannel {
  address: string;
  kind: ChannelKind;
  signer: string;
  deposit: string;
  settled: string;
  status: ChannelStatus;
  /** Cumulative billed on this channel. */
  spent: string;
  /** The highest voucher held: the buyer's (session) or CUSP's operator voucher (operator). */
  best: ChannelVoucher | null;
  /**
   * The highest voucher whose cumulative is at most `spent`: the only one the settler may claim, so CUSP never
   * settles headroom the buyer prepaid for requests that were not billed.
   */
  claimable: ChannelVoucher | null;
  /** Session credit (see ChannelInfo.creditMicro). */
  credit: string;
  payer?: string;
}

interface StoredState {
  v: 1;
  accountId: string;
  /** `acct:<id>` or `chan:<channel>`. */
  session: string;
  starterGranted: boolean;
  creditsGranted: string;
  creditsSpent: string;
  channel: StoredChannel | null;
}

interface StoredHold {
  amount: string;
  /** Fixed-price hold (x402 `exact` and `batch-settlement`): a served request bills the whole amount. */
  flat?: boolean;
  source: "credits" | "channel";
  mode: PaymentMode;
  channel: string | null;
  createdAt: number;
  /** The API key the request came with, for its daily cap. */
  key?: string;
  /** The allowance it draws on, by id: one that replaced it is not charged for it. */
  allowance?: string;
  /**
   * The voucher that came with the request, when a higher one is already held (its request was not billed). Billing this
   * request makes it claimable; the higher one would not be, and CUSP could not collect what it served.
   */
  voucher?: ChannelVoucher;
}

/** Part of an allowance taken by a request that is held on another ledger. */
interface StoredDraw {
  allowance: string;
  amount: string;
}

/** What one API key was billed over its life. `whole` is false until spend from before this record existed is added. */
interface StoredKeyTotal {
  total: string;
  whole: boolean;
}

/** What was billed in one UTC day. */
interface StoredDay {
  day: string;
  total: string;
  keys: Record<string, string>;
}

interface StoredCapture {
  mode: PaymentMode;
  billed: string;
  channel: string | null;
  cumulative: string | null;
  capped: boolean;
  voucher: ChannelVoucher | null;
}

export type CaptureResult = ({ ok: true } & Capture) | { ok: false; code: "unknown_hold"; reason: string };
export type AttachResult = { ok: true } | { ok: false; reason: string };

const big = (s: string) => BigInt(s);
const STATE = "state";
const NONCE = "nonce:";
const HOLD = "hold:";
const CAP = "cap:";
const DAY = "day";
const KEY_TOTAL = "keytotal:";
/** `KeyState` per key, and `*` for every key of the account. */
const KEY_STATE = "keystate:";
/** What a request paid on another ledger took from a key's allowance: `draw:<key>:<request>`. */
const DRAW = "draw:";
/** Unix ms of the holds a key took in the last minute, for its rate limit. */
const KEY_RATE = "keyrate:";
const RATE_WINDOW_MS = 60_000;

export class ChannelSessionCore {
  private readonly lock = new Mutex();
  private readonly storage: PaymentStorage;
  private readonly cfg: SessionConfig;
  private readonly now: () => number;
  private readonly depositCap: bigint;
  private readonly holdTtl: number;

  constructor(storage: PaymentStorage, cfg: SessionConfig = {}) {
    this.storage = storage;
    this.cfg = cfg;
    this.now = cfg.now ?? Date.now;
    this.depositCap = cfg.operatorDepositCapMicro ?? DEFAULT_OPERATOR_DEPOSIT_CAP_MICRO;
    this.holdTtl = cfg.holdTtlMs ?? DEFAULT_HOLD_TTL_MS;
  }

  /** Create the state on first sight, with no credits. */
  ensure(accountId: string, session = `acct:${accountId}`): Promise<void> {
    return this.lock.run(async () => {
      if (await this.storage.get<StoredState>(STATE)) return;
      await this.storage.put<StoredState>(STATE, { v: 1, accountId, session, starterGranted: false, creditsGranted: "0", creditsSpent: "0", channel: null });
    });
  }

  /** The starter grant (docs/spec.md section 7: 2 USDC of test value by default). At most once, accounts only. */
  grantStarter(amountMicro: string): Promise<BalanceView> {
    const amount = big(amountMicro);
    return this.lock.run(async () => {
      const s = await this.state();
      if (!s.starterGranted && !s.session.startsWith("chan:")) {
        s.starterGranted = true;
        s.creditsGranted = (big(s.creditsGranted) + amount).toString();
        await this.storage.put(STATE, s);
      }
      return this.viewOf(s, await this.liveHolds());
    });
  }

  /** Add test credits (admin top-up, faucet, referral). */
  grantCredits(amountMicro: string): Promise<BalanceView> {
    const amount = big(amountMicro);
    if (amount <= 0n) throw new RangeError("grant must be positive");
    return this.lock.run(async () => {
      const s = await this.state();
      s.creditsGranted = (big(s.creditsGranted) + amount).toString();
      await this.storage.put(STATE, s);
      return this.viewOf(s, await this.liveHolds());
    });
  }

  /**
   * Attach an admitted channel, or refresh it from chain (deposit after `top_up`, the settled watermark, `Closing`).
   * Refuses an operator channel above the deposit cap, and replacing an open channel that still has holds.
   */
  attachChannel(info: ChannelInfo): Promise<AttachResult> {
    const deposit = big(info.depositMicro);
    const settled = big(info.settledMicro ?? "0");
    return this.lock.run(async (): Promise<AttachResult> => {
      const s = await this.state();
      if (info.kind === "operator") {
        if (!this.cfg.operatorKey) return { ok: false, reason: "this gateway has no operator key configured" };
        if (deposit > this.depositCap) return { ok: false, reason: `operator-mode deposit ${formatUsdc(deposit)} is above the ${formatUsdc(this.depositCap)} USDC cap: CUSP's key could sign all of it` };
      }
      const cur = s.channel;
      if (cur && cur.address === info.address) {
        if (deposit < big(cur.deposit)) return { ok: false, reason: "a channel's deposit never goes down while it is open" };
        cur.deposit = deposit.toString();
        if (info.settledMicro !== undefined) cur.settled = settled.toString();
        cur.status = info.status ?? cur.status;
      } else {
        if (cur && cur.status === "open" && (await this.liveHolds()).some((h) => h.source === "channel")) {
          return { ok: false, reason: "the current channel still has requests in flight" };
        }
        s.channel = { address: info.address, kind: info.kind, signer: info.signer, deposit: deposit.toString(), settled: settled.toString(), status: info.status ?? "open", spent: settled.toString(), best: null, claimable: null, credit: info.creditMicro ?? "0", ...(info.payer ? { payer: info.payer } : {}) };
      }
      await this.storage.put(STATE, s);
      return { ok: true };
    });
  }

  /** Single-use `x-cusp-auth` nonces for session-mode requests on this channel. */
  useNonce(signer: string, nonce: string, ttlSecs = 300): Promise<boolean> {
    return this.lock.run(() => useNonceIn(this.storage, NONCE, `${signer}:${nonce}`, this.now(), ttlSecs * 1000));
  }

  /**
   * What the chain says about the attached channel: its deposit (after a `top_up`), the settled watermark and
   * whether it is closing or closed. A closing channel takes no new holds.
   */
  syncChannel(address: string, info: { depositMicro: string; settledMicro: string; status: ChannelStatus }): Promise<boolean> {
    return this.lock.run(async () => {
      const s = await this.state();
      const ch = s.channel;
      if (!ch || ch.address !== address) return false;
      if (big(info.depositMicro) > big(ch.deposit)) ch.deposit = info.depositMicro;
      if (big(info.settledMicro) > big(ch.settled)) ch.settled = info.settledMicro;
      ch.status = info.status;
      await this.storage.put(STATE, s);
      return true;
    });
  }

  /** Requests being served against the channel right now, not billed yet. */
  inFlight(): Promise<number> {
    return this.lock.run(async () => {
      const s = await this.state();
      return (await this.liveHolds()).filter((h) => h.source === "channel" && h.channel === s.channel?.address).length;
    });
  }

  /**
   * Stop taking requests before a cooperative close. Refused while requests are in flight: closing pays out what is
   * billed so far and refunds the rest, so those requests would be served, paid to their providers and never collected.
   */
  beginClose(): Promise<{ ok: boolean; inFlight: number }> {
    return this.lock.run(async () => {
      const s = await this.state();
      const ch = s.channel;
      if (!ch) return { ok: false, inFlight: 0 };
      const inFlight = (await this.liveHolds()).filter((h) => h.source === "channel" && h.channel === ch.address).length;
      if (inFlight) return { ok: false, inFlight };
      if (ch.status === "open") {
        ch.status = "closing";
        await this.storage.put(STATE, s);
      }
      return { ok: true, inFlight: 0 };
    });
  }

  /** What a hold of `amount` would use, without reserving anything. */
  quote(amountMicro: string, voucher?: ChannelVoucher | null): Promise<QuoteResult> {
    const amount = big(amountMicro);
    return this.lock.run(async (): Promise<QuoteResult> => {
      const s = await this.state();
      const holds = await this.liveHolds();
      const credits = this.creditsAvailable(s, holds);
      if (credits >= amount && credits > 0n) return { ok: true, mode: "credits", availableMicro: credits.toString() };
      const ch = s.channel;
      if (!ch) return { ok: false, mode: null, availableMicro: credits.toString(), reason: noFundsReason(credits, amount) };
      let best = ch.best;
      if (voucher && ch.kind === "session") {
        const v = this.acceptVoucher(ch, voucher);
        if (!v.ok) return { ok: false, mode: null, availableMicro: "0", reason: v.reason };
        best = v.best;
      }
      const avail = this.channelAvailable(ch, holds, best);
      if (ch.status !== "open") return { ok: false, mode: null, availableMicro: "0", reason: "the channel is closing; open a new one" };
      if (avail >= amount) return { ok: true, mode: ch.kind, availableMicro: avail.toString() };
      const most = credits > avail ? credits : avail;
      return { ok: false, mode: null, availableMicro: most.toString(), reason: noFundsReason(most, amount, ch.kind === "session") };
    });
  }

  /** Reserve `amount` for `requestId`. A session buyer's voucher for this request is checked and kept first. */
  hold(requestId: string, amountMicro: string, voucher?: ChannelVoucher | null, opts: { flat?: boolean; caps?: SpendCaps } = {}): Promise<HoldResult> {
    const amount = big(amountMicro);
    if (amount < 0n) throw new RangeError("hold amount must not be negative");
    return this.lock.run(async (): Promise<HoldResult> => {
      const s = await this.state();
      const refuse = (code: NonNullable<Extract<HoldResult, { ok: false }>["code"]>, reason: string, available: bigint): Extract<HoldResult, { ok: false }> => ({ ok: false, code, reason, availableMicro: available.toString(), neededMicro: amountMicro });
      const existing = await this.storage.get<StoredHold>(HOLD + requestId);
      if (existing && !this.expired(existing)) return { ok: true, hold: this.toHold(s, requestId, existing) };
      if (await this.storage.get(CAP + requestId)) return refuse("request_done", `request ${requestId} was already captured`, 0n);

      await this.dropExpired();
      const holds = await this.liveHolds();
      const keyId = opts.caps?.key;
      const stopped = keyId ? await this.keyStateRefusal(keyId) : null;
      if (stopped) return { ...refuse(stopped.code, stopped.reason, 0n), at: stopped.at };
      const allowance = keyId && opts.caps?.keyNeedsAllowance ? await this.allowanceOf(keyId, holds) : null;
      if (opts.caps?.keyNeedsAllowance && (!allowance || amount > big(allowance.leftMicro))) {
        return refuse("approval_required", allowance ? `the key's allowance has ${formatUsdc(big(allowance.leftMicro))} USDC left` : "the key has no allowance running", big(allowance?.leftMicro ?? "0"));
      }
      const recent = keyId && opts.caps?.keyRatePerMin ? ((await this.storage.get<number[]>(KEY_RATE + keyId)) ?? []).filter((t) => t > this.now() - RATE_WINDOW_MS) : null;
      if (recent && recent.length >= opts.caps!.keyRatePerMin!) {
        const retryAfterS = Math.max(1, Math.ceil((recent[0]! + RATE_WINDOW_MS - this.now()) / 1000));
        return { ...refuse("agent_rate_limit", `this API key may start ${opts.caps!.keyRatePerMin} requests a minute and has started ${recent.length} in the last minute; retry in ${retryAfterS} s`, 0n), retryAfterS };
      }
      const day = opts.caps ? await this.today() : null;
      const away = opts.caps?.keyElsewhere;
      const keyTotal = keyId ? big((await this.keyTotal(keyId)).total) + big(away?.totalMicro ?? "0") : 0n;
      const capped = opts.caps ? this.overCap(day!, keyTotal, holds, amount, opts.caps) : null;
      if (capped) return refuse(capped.code, capped.reason, capped.left);
      const credits = this.creditsAvailable(s, holds);
      const extra = { ...(opts.flat ? { flat: true } : {}), ...(opts.caps?.key ? { key: opts.caps.key } : {}), ...(allowance ? { allowance: allowance.id } : {}) };
      let rec: StoredHold;
      let left: bigint;
      let own: ChannelVoucher | null = null;
      if (credits >= amount && credits > 0n) {
        rec = { amount: amountMicro, source: "credits", mode: "credits", channel: null, createdAt: this.now(), ...extra };
        left = credits - amount;
      } else if (s.channel) {
        const ch = s.channel;
        if (voucher && ch.kind === "session") {
          const v = this.acceptVoucher(ch, voucher);
          if (!v.ok) return refuse("invalid_voucher", v.reason, this.channelAvailable(ch, holds, ch.best));
          if (v.best !== ch.best) {
            ch.best = v.best;
            this.updateClaimable(ch);
            await this.storage.put(STATE, s);
          } else if (opts.flat && ch.best && big(voucher.cumulative) < big(ch.best.cumulative)) {
            own = { channel: voucher.channel, cumulative: big(voucher.cumulative).toString(), expiresAt: "0", signer: voucher.signer, signature: voucher.signature };
          }
        }
        if (ch.status !== "open") return refuse("channel_closing", "the channel is closing and takes no new requests; open a new one", 0n);
        const avail = this.channelAvailable(ch, holds, ch.best);
        if (avail < amount) {
          const most = credits > avail ? credits : avail;
          return refuse("payment_required", noFundsReason(most, amount, ch.kind === "session"), most);
        }
        rec = { amount: amountMicro, source: "channel", mode: ch.kind, channel: ch.address, createdAt: this.now(), ...extra, ...(own ? { voucher: own } : {}) };
        left = avail - amount;
      } else {
        return refuse("payment_required", noFundsReason(credits, amount), credits);
      }
      await this.storage.putAll({ [HOLD + requestId]: rec, ...(recent ? { [KEY_RATE + keyId!]: [...recent, this.now()] } : {}) });
      const key = keyId ? { todayMicro: (big(day!.keys[keyId] ?? "0") + big(away?.todayMicro ?? "0")).toString(), totalMicro: keyTotal.toString(), heldMicro: (heldBy(holds, keyId) + big(away?.heldMicro ?? "0") + amount).toString() } : undefined;
      return { ok: true, hold: this.toHold(s, requestId, rec), fundsLeftMicro: left.toString(), ...(key ? { key } : {}) };
    });
  }

  /** Bill `actual` (capped at the hold) for `requestId`. A second capture returns the first, unchanged. */
  capture(requestId: string, actualMicro: string): Promise<CaptureResult> {
    const actual = big(actualMicro);
    if (actual < 0n) throw new RangeError("actual must not be negative");
    return this.lock.run(async (): Promise<CaptureResult> => {
      const done = await this.storage.get<StoredCapture>(CAP + requestId);
      if (done) return fromStoredCapture(requestId, done, true);
      const h = await this.storage.get<StoredHold>(HOLD + requestId);
      if (!h || this.expired(h)) return { ok: false, code: "unknown_hold", reason: `no live hold for request ${requestId} (released, expired or never made)` };
      const s = await this.state();
      const limit = big(h.amount);
      const billed = h.flat ? (actual > 0n ? limit : 0n) : actual > limit ? limit : actual;
      let cumulative: bigint | null = null;
      let voucher: ChannelVoucher | null = null;
      if (h.source === "credits") {
        s.creditsSpent = (big(s.creditsSpent) + billed).toString();
      } else {
        const ch = s.channel;
        if (!ch || ch.address !== h.channel) return { ok: false, code: "unknown_hold", reason: "the hold's channel is no longer attached" };
        const spent = big(ch.spent) + billed;
        ch.spent = spent.toString();
        cumulative = spent;
        if (ch.kind === "operator" && billed > 0n) {
          // The operator signs exactly what was served. The cap check at attach keeps this under the deposit.
          voucher = signChannelVoucher(this.operatorKey(), ch.address, spent);
          ch.best = voucher;
        }
        if (h.voucher && big(h.voucher.cumulative) <= spent && (!ch.claimable || big(h.voucher.cumulative) > big(ch.claimable.cumulative))) ch.claimable = h.voucher;
        this.updateClaimable(ch);
      }
      const rec: StoredCapture = { mode: h.mode, billed: billed.toString(), channel: h.channel, cumulative: cumulative?.toString() ?? null, capped: actual > limit, voucher };
      const day = await this.today();
      day.total = (big(day.total) + billed).toString();
      const keyTotals: Record<string, StoredKeyTotal | KeyState> = {};
      if (h.key) {
        day.keys[h.key] = (big(day.keys[h.key] ?? "0") + billed).toString();
        const t = await this.keyTotal(h.key);
        keyTotals[KEY_TOTAL + h.key] = { ...t, total: (big(t.total) + billed).toString() };
        const st = h.allowance ? await this.storage.get<KeyState>(KEY_STATE + h.key) : undefined;
        if (st?.allowance && st.allowance.id === h.allowance) keyTotals[KEY_STATE + h.key] = { ...st, allowance: { ...st.allowance, usedMicro: (big(st.allowance.usedMicro) + billed).toString() } };
      }
      // The charge and its capture record are written as one, so a crash can never leave a charge that a retry repeats.
      // A hold left behind by a crash just expires.
      await this.storage.putAll({ [STATE]: s, [CAP + requestId]: rec, [DAY]: day, ...keyTotals });
      await this.storage.delete(HOLD + requestId);
      return fromStoredCapture(requestId, rec, false);
    });
  }

  /** Free a hold without billing. Unknown or already captured: no-op. */
  release(requestId: string): Promise<boolean> {
    return this.lock.run(async () => this.storage.delete(HOLD + requestId));
  }

  /** The highest voucher the settler may claim: at most what was billed (see `claimable`). */
  bestVoucher(): Promise<ChannelVoucher | null> {
    return this.lock.run(async () => (await this.state()).channel?.claimable ?? null);
  }

  view(): Promise<BalanceView> {
    return this.lock.run(async () => this.viewOf(await this.state(), await this.liveHolds()));
  }

  /** Drop holds past their TTL. Safe on an alarm. Returns how many were dropped. */
  sweepExpiredHolds(): Promise<number> {
    return this.lock.run(() => this.dropExpired());
  }

  /** Billed so far this UTC day. */
  spentToday(): Promise<{ totalMicro: string; keys: Record<string, string> }> {
    return this.lock.run(async () => {
      const d = await this.today();
      return { totalMicro: d.total, keys: d.keys };
    });
  }

  /** What each key spent today and over its life. `whole: false` means spend from before the record is missing: see `seedKeys`. */
  keySpend(keys: string[]): Promise<Record<string, KeySpend & { whole: boolean }>> {
    return this.lock.run(async () => {
      const day = await this.today();
      const holds = await this.liveHolds();
      const out: Record<string, KeySpend & { whole: boolean }> = {};
      for (const k of keys) {
        const t = await this.keyTotal(k);
        const allowance = await this.allowanceOf(k, holds);
        out[k] = { todayMicro: day.keys[k] ?? "0", totalMicro: t.total, heldMicro: heldBy(holds, k).toString(), whole: t.whole, ...(allowance ? { allowance } : {}) };
      }
      return out;
    });
  }

  /**
   * Complete the life totals of keys that were used before the ledger kept them, from the request records. The records
   * include what this ledger already counted, so the larger of the two is the total; a second call changes nothing.
   */
  seedKeys(totals: Record<string, string>): Promise<void> {
    return this.lock.run(async () => {
      const out: Record<string, StoredKeyTotal> = {};
      for (const [k, recorded] of Object.entries(totals)) {
        const t = await this.keyTotal(k);
        if (!t.whole) out[KEY_TOTAL + k] = { total: big(recorded) > big(t.total) ? recorded : t.total, whole: true };
      }
      if (Object.keys(out).length) await this.storage.putAll(out);
    });
  }

  /** Set what the owner changed on a key (or `*`, every key) that must take effect at once. Null fields clear. */
  setKeyState(key: string, patch: KeyState): Promise<KeyState> {
    return this.lock.run(async () => {
      const cur = (await this.storage.get<KeyState>(KEY_STATE + key)) ?? {};
      const next: KeyState = { ...cur, ...patch };
      for (const k of Object.keys(next) as (keyof KeyState)[]) if (next[k] == null) delete next[k];
      if (Object.keys(next).length) await this.storage.put(KEY_STATE + key, next);
      else await this.storage.delete(KEY_STATE + key);
      return next;
    });
  }

  /**
   * Take `amount` from the key's allowance for a request held on another ledger: an agent paying from its own channel. It
   * counts in full until `settleAllowance` says what was billed, and stays so if that never comes, so the allowance can
   * end up under-spent but never over-spent.
   */
  drawAllowance(key: string, requestId: string, amountMicro: string): Promise<{ ok: boolean; leftMicro: string }> {
    const amount = big(amountMicro);
    return this.lock.run(async () => {
      const id = `${DRAW}${key}:${requestId}`;
      const a = await this.allowanceOf(key, await this.liveHolds());
      if (await this.storage.get(id)) return { ok: true, leftMicro: a?.leftMicro ?? "0" };
      for (const [k, d] of await this.storage.list<StoredDraw>({ prefix: `${DRAW}${key}:` })) if (d.allowance !== a?.id) await this.storage.delete(k);
      if (!a || amount > big(a.leftMicro)) return { ok: false, leftMicro: a?.leftMicro ?? "0" };
      await this.storage.put(id, { allowance: a.id, amount: amountMicro } satisfies StoredDraw);
      return { ok: true, leftMicro: (big(a.leftMicro) - amount).toString() };
    });
  }

  /** What a drawn request was billed, "0" when it was not. A second call changes nothing. */
  settleAllowance(key: string, requestId: string, billedMicro: string): Promise<void> {
    return this.lock.run(async () => {
      const id = `${DRAW}${key}:${requestId}`;
      const d = await this.storage.get<StoredDraw>(id);
      if (!d) return;
      const st = await this.storage.get<KeyState>(KEY_STATE + key);
      if (st?.allowance?.id === d.allowance) await this.storage.put(KEY_STATE + key, { ...st, allowance: { ...st.allowance, usedMicro: (big(st.allowance.usedMicro) + big(billedMicro)).toString() } });
      await this.storage.delete(id);
    });
  }

  // ---------------------------------------------------------------- internals

  /** The key's allowance if it is still running, with what is left once its live holds are counted. */
  private async allowanceOf(key: string, holds: StoredHold[]): Promise<(KeyAllowance & { leftMicro: string }) | null> {
    const a = (await this.storage.get<KeyState>(KEY_STATE + key))?.allowance;
    if (!a || this.now() >= a.expiresAt) return null;
    const draws = [...(await this.storage.list<StoredDraw>({ prefix: `${DRAW}${key}:` })).values()];
    const left = big(a.amountMicro) - big(a.usedMicro) - [...holds, ...draws].filter((h) => h.allowance === a.id).reduce((n, h) => n + big(h.amount), 0n);
    return { ...a, leftMicro: (left > 0n ? left : 0n).toString() };
  }

  /** Why the owner's switches refuse `key` right now, if they do. */
  private async keyStateRefusal(key: string): Promise<{ code: "agent_revoked" | "agents_stopped" | "agent_paused"; reason: string; at: number } | null> {
    const own = (await this.storage.get<KeyState>(KEY_STATE + key)) ?? {};
    const all = (await this.storage.get<KeyState>(KEY_STATE + "*")) ?? {};
    if (own.revokedAt) return { code: "agent_revoked", reason: "this API key was revoked by its owner", at: own.revokedAt };
    if (all.stoppedAt) return { code: "agents_stopped", reason: "the owner stopped every agent of this account", at: all.stoppedAt };
    if (own.pausedAt) return { code: "agent_paused", reason: "the owner paused this agent", at: own.pausedAt };
    return null;
  }

  private async keyTotal(key: string): Promise<StoredKeyTotal> {
    return (await this.storage.get<StoredKeyTotal>(KEY_TOTAL + key)) ?? { total: "0", whole: false };
  }

  private async dropExpired(): Promise<number> {
    let n = 0;
    for (const [k, h] of await this.storage.list<StoredHold>({ prefix: HOLD })) if (this.expired(h)) n += (await this.storage.delete(k)) ? 1 : 0;
    return n;
  }

  private async today(): Promise<StoredDay> {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const d = await this.storage.get<StoredDay>(DAY);
    return d?.day === day ? d : { day, total: "0", keys: {} };
  }

  private overCap(d: StoredDay, keyTotal: bigint, holds: StoredHold[], amount: bigint, caps: SpendCaps): { code: "daily_cap" | "key_cap" | "key_total_cap"; reason: string; left: bigint } | null {
    const check = (code: "daily_cap" | "key_cap" | "key_total_cap", who: string, kind: "daily" | "total", cap: string, spent: bigint, held: bigint) => {
      const left = big(cap) - spent - held;
      if (amount <= left) return null;
      return { code, left: left > 0n ? left : 0n, reason: `${who} has used ${formatUsdc(spent)} of its ${formatUsdc(big(cap))} USDC ${kind} cap${held > 0n ? ` with ${formatUsdc(held)} more in flight` : ""}; this request may cost up to ${formatUsdc(amount)}` };
    };
    const sum = (hs: StoredHold[]) => hs.reduce((n, h) => n + big(h.amount), 0n);
    const { key } = caps;
    const held = key ? heldBy(holds, key) + big(caps.keyElsewhere?.heldMicro ?? "0") : 0n;
    return (
      (caps.dailyMicro ? check("daily_cap", "this account", "daily", caps.dailyMicro, big(d.total), sum(holds)) : null) ??
      (key && caps.keyTotalMicro ? check("key_total_cap", "this API key", "total", caps.keyTotalMicro, keyTotal, held) : null) ??
      (key && caps.keyDailyMicro ? check("key_cap", "this API key", "daily", caps.keyDailyMicro, big(d.keys[key] ?? "0") + big(caps.keyElsewhere?.todayMicro ?? "0"), held) : null)
    );
  }

  private async state(): Promise<StoredState> {
    const s = await this.storage.get<StoredState>(STATE);
    if (!s) throw new Error("ChannelSession used before ensure()");
    return s;
  }

  private viewOf(s: StoredState, holds: StoredHold[]): BalanceView {
    const held = holds.reduce((n, h) => n + big(h.amount), 0n);
    const ch = s.channel;
    return {
      account: s.accountId,
      creditsMicro: this.creditsAvailable(s, holds).toString(),
      heldMicro: held.toString(),
      spentMicro: (big(s.creditsSpent) + (ch ? big(ch.spent) : 0n)).toString(),
      starterGranted: s.starterGranted,
      channel: ch
        ? {
            address: ch.address,
            kind: ch.kind,
            status: ch.status,
            depositMicro: ch.deposit,
            spentMicro: ch.spent,
            settledMicro: ch.settled,
            voucherMicro: ch.best ? ch.best.cumulative : "0",
            availableMicro: this.channelAvailable(ch, holds, ch.best).toString(),
            ...(ch.payer ? { payer: ch.payer } : {}),
          }
        : null,
    };
  }

  private expired(h: StoredHold): boolean {
    return this.now() - h.createdAt > this.holdTtl;
  }

  private async liveHolds(): Promise<StoredHold[]> {
    return [...(await this.storage.list<StoredHold>({ prefix: HOLD })).values()].filter((h) => !this.expired(h));
  }

  private creditsAvailable(s: StoredState, holds: StoredHold[]): bigint {
    const held = holds.filter((h) => h.source === "credits").reduce((n, h) => n + big(h.amount), 0n);
    const left = big(s.creditsGranted) - big(s.creditsSpent) - held;
    return left > 0n ? left : 0n;
  }

  private channelAvailable(ch: StoredChannel, holds: StoredHold[], best: ChannelVoucher | null): bigint {
    // Operator mode spends up to the deposit (CUSP signs); session mode only up to what the buyer signed.
    const deposit = big(ch.deposit);
    const signed = (best ? big(best.cumulative) : 0n) + big(ch.credit ?? "0");
    const cap = ch.kind === "operator" ? deposit : signed < deposit ? signed : deposit;
    const held = holds.filter((h) => h.source === "channel" && h.channel === ch.address).reduce((n, h) => n + big(h.amount), 0n);
    const left = cap - big(ch.spent) - held;
    return left > 0n ? left : 0n;
  }

  /** `best` becomes claimable once billing has caught up with it. */
  private updateClaimable(ch: StoredChannel): void {
    const b = ch.best;
    if (!b || big(b.cumulative) > big(ch.spent)) return;
    if (!ch.claimable || big(b.cumulative) > big(ch.claimable.cumulative)) ch.claimable = b;
  }

  /** A session voucher that verifies and does not go backwards becomes the best one. */
  private acceptVoucher(ch: StoredChannel, v: ChannelVoucher): { ok: true; best: ChannelVoucher | null } | { ok: false; reason: string } {
    const c = checkChannelVoucher(v, { channel: ch.address, signer: ch.signer, deposit: big(ch.deposit), nowSecs: Math.floor(this.now() / 1000) });
    if (!c.ok) return c;
    if (c.expiresAt !== 0n) return { ok: false, reason: "session vouchers must not expire (expiresAt 0): the settler may claim them at any time within the grace" };
    if (c.cumulative < big(ch.spent)) return { ok: false, reason: `voucher cumulative ${c.cumulative} is below what was already served (${ch.spent}); sign at least that` };
    if (ch.best && c.cumulative <= big(ch.best.cumulative)) return { ok: true, best: ch.best };
    return { ok: true, best: { channel: v.channel, cumulative: c.cumulative.toString(), expiresAt: "0", signer: v.signer, signature: v.signature } };
  }

  private operatorKey(): Ed25519Seed {
    if (!this.cfg.operatorKey) throw new Error("operator key not configured");
    return this.cfg.operatorKey;
  }

  private toHold(s: StoredState, requestId: string, h: StoredHold): Hold {
    return { requestId, account: s.accountId, mode: h.mode, amountMicro: h.amount, session: s.session, channel: h.channel };
  }
}

const heldBy = (holds: StoredHold[], key: string) => holds.filter((h) => h.key === key).reduce((n, h) => n + big(h.amount), 0n);

function fromStoredCapture(requestId: string, c: StoredCapture, replay: boolean): CaptureResult {
  return { ok: true, requestId, mode: c.mode, billedMicro: c.billed, channel: c.channel, cumulativeMicro: c.cumulative, capped: c.capped, replay, voucher: c.voucher };
}

function noFundsReason(available: bigint, needed: bigint, session = false): string {
  const hint = session ? "sign a voucher with more headroom or top up the channel" : "top up your channel or open one";
  return `this request can cost up to ${formatUsdc(needed)} USDC and ${formatUsdc(available)} is available; ${hint}`;
}
