/**
 * The payment engine (docs/spec.md section 7). It routes each payer to its `ChannelSession` and each provider to
 * its `ProviderLedger`. In the Worker those are the `AccountLedger` and `ProviderLedger` Durable Objects
 * (`ledger.ts`, `doBackends`); in tests and the localnet run they are in-process cores (`memoryBackends`). The
 * engine is the same either way.
 */
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

import { ChannelSessionCore, type AttachResult, type CaptureResult, type ChannelInfo, type SessionConfig } from "./channel-session";
import { ProviderLedgerCore, type Leg2ChannelInfo, type Leg2Status, type LedgerConfig, type LedgerSnapshot, type TopUpPlan } from "./provider-ledger";
import type { VoucherSource } from "./settler";
import { MemoryStorage, prefixed, type PaymentStorage } from "./storage";
import { PaymentError, type AccountRef, type BalanceView, type Capture, type ChannelVoucher, type Hold, type HoldResult, type PaymentEngine, type QuoteResult, type SignedReceiptV1, type SpendCaps } from "./types";

/** The calls the engine makes on a `ChannelSession`. `ChannelSessionCore` and the `AccountLedger` DO stub both fit. */
export interface ChannelSessionApi {
  ensure(accountId: string, session?: string): Promise<void>;
  grantStarter(amountMicro: string): Promise<BalanceView>;
  grantCredits(amountMicro: string): Promise<BalanceView>;
  attachChannel(info: ChannelInfo): Promise<AttachResult>;
  quote(amountMicro: string, voucher?: ChannelVoucher | null): Promise<QuoteResult>;
  hold(requestId: string, amountMicro: string, voucher?: ChannelVoucher | null, opts?: { flat?: boolean; caps?: SpendCaps }): Promise<HoldResult>;
  capture(requestId: string, actualMicro: string): Promise<CaptureResult>;
  release(requestId: string): Promise<boolean>;
  bestVoucher(): Promise<ChannelVoucher | null>;
  syncChannel(address: string, info: { depositMicro: string; settledMicro: string; status: "open" | "closing" | "closed" }): Promise<boolean>;
  inFlight(): Promise<number>;
  beginClose(): Promise<{ ok: boolean; inFlight: number }>;
  view(): Promise<BalanceView>;
  useNonce(signer: string, nonce: string, ttlSecs?: number): Promise<boolean>;
}

/** The calls the engine makes on a `ProviderLedger`. `ProviderLedgerCore` and its DO stub both fit. */
export interface ProviderLedgerApi {
  ensure(provider: string): Promise<void>;
  attachChannel(info: Leg2ChannelInfo): Promise<{ ok: true; voucher: VoucherFrame | null } | { ok: false; reason: string }>;
  markChannel(status: Leg2Status, settledMicro?: string): Promise<void>;
  credit(requestId: string, amountMicro: string): Promise<{ voucher: VoucherFrame | null; replay: boolean; withheld: boolean }>;
  withhold(requestId: string, amountMicro: string, reason: string): Promise<{ withheld: boolean }>;
  latest(): Promise<VoucherFrame | null>;
  snapshot(): Promise<LedgerSnapshot>;
  topUpPlan(targetHeadroomMicro?: string): Promise<TopUpPlan>;
}

export interface EngineBackends {
  session(key: string): ChannelSessionApi;
  ledger(provider: string): ProviderLedgerApi;
}

export interface EngineOptions {
  backends: EngineBackends;
  /**
   * Session mode: look a channel up on chain and run admission the first time a buyer uses it. Returns the channel
   * as the session should hold it, or why it is refused. Without it, session channels must be attached first.
   */
  admitSessionChannel?(channel: string, account: string): Promise<ChannelInfo | { refused: string }>;
}

/** The `ChannelSession` key for a payer: one per account, or one per session channel. */
export function sessionKeyOf(account: AccountRef): string {
  return account.session ? `chan:${account.session.channel}` : `acct:${account.id}`;
}

export class CuspPaymentEngine implements PaymentEngine {
  private readonly backends: EngineBackends;
  private readonly admit: EngineOptions["admitSessionChannel"];

  constructor(opts: EngineOptions) {
    this.backends = opts.backends;
    this.admit = opts.admitSessionChannel;
  }

  async quote(account: AccountRef, worstCaseMicro: bigint): Promise<QuoteResult> {
    const s = await this.open(account);
    if ("refused" in s) return { ok: false, mode: null, availableMicro: "0", reason: s.refused.reason };
    return s.quote(worstCaseMicro.toString(), account.session?.voucher ?? null);
  }

  async hold(account: AccountRef, requestId: string, worstCaseMicro: bigint, opts: { flat?: boolean; caps?: SpendCaps } = {}): Promise<HoldResult> {
    if (!requestId) throw new PaymentError("bad_request", "requestId is required");
    const s = await this.open(account);
    if ("refused" in s) return { ok: false, availableMicro: "0", neededMicro: worstCaseMicro.toString(), code: s.refused.code, reason: s.refused.reason };
    return s.hold(requestId, worstCaseMicro.toString(), account.session?.voucher ?? null, { ...(opts.flat || account.session?.flat ? { flat: true } : {}), ...(opts.caps ? { caps: opts.caps } : {}) });
  }

  async capture(hold: Hold, actualMicro: bigint, receipt: SignedReceiptV1): Promise<Capture> {
    if (receipt.receipt.requestId !== hold.requestId) throw new PaymentError("receipt_mismatch", `receipt is for ${receipt.receipt.requestId}, hold is for ${hold.requestId}`, 500);
    const r = await this.sessionOf(hold).capture(hold.requestId, actualMicro.toString());
    if (!r.ok) throw new PaymentError(r.code, r.reason, 409);
    const { ok: _ok, ...capture } = r;
    return capture;
  }

  async release(hold: Hold): Promise<void> {
    await this.sessionOf(hold).release(hold.requestId);
  }

  async creditProvider(provider: string, amountMicro: bigint, requestId: string): Promise<VoucherFrame | null> {
    return (await (await this.ledgerOf(provider)).credit(requestId, amountMicro.toString())).voucher;
  }

  // ---------------------------------------------------------------- beyond the interface: accounts and leg 2

  /** Credits, channel and holds for `GET /v1/account`. */
  async view(account: AccountRef): Promise<BalanceView> {
    const s = await this.open(account);
    if ("refused" in s) throw new PaymentError(s.refused.code, s.refused.reason, 402);
    return s.view();
  }

  /** The ledger's own record of a channel, without admitting an unknown one from chain. */
  async known(account: AccountRef): Promise<BalanceView["channel"]> {
    const s = this.backends.session(sessionKeyOf(account));
    await s.ensure(account.id, sessionKeyOf(account));
    return (await s.view()).channel;
  }

  async grantStarter(account: AccountRef, amountMicro: bigint): Promise<BalanceView> {
    const s = this.backends.session(sessionKeyOf(account));
    await s.ensure(account.id, sessionKeyOf(account));
    return s.grantStarter(amountMicro.toString());
  }

  async grantCredits(account: AccountRef, amountMicro: bigint): Promise<BalanceView> {
    const s = this.backends.session(sessionKeyOf(account));
    await s.ensure(account.id, sessionKeyOf(account));
    return s.grantCredits(amountMicro.toString());
  }

  /** Attach an admitted operator or session channel (after `/v1/account/channel/open` confirms), or refresh it. */
  async attachChannel(account: AccountRef, info: ChannelInfo): Promise<void> {
    const s = this.backends.session(sessionKeyOf(account));
    await s.ensure(account.id, sessionKeyOf(account));
    const r = await s.attachChannel(info);
    if (!r.ok) throw new PaymentError("channel_refused", r.reason, 409);
  }

  /** The highest leg-1 voucher held for a payer's channel, for the settler. */
  async bestVoucher(account: AccountRef): Promise<ChannelVoucher | null> {
    return this.backends.session(sessionKeyOf(account)).bestVoucher();
  }

  /** Records a session-mode request nonce on the payer's session; false when replayed. */
  async useNonce(account: AccountRef, signer: string, nonce: string, ttlSecs?: number): Promise<boolean> {
    const key = sessionKeyOf(account);
    const s = this.backends.session(key);
    await s.ensure(account.id, key);
    return s.useNonce(signer, nonce, ttlSecs);
  }

  /** Stop a payer's channel taking requests, before closing it; refused while some are in flight. */
  async beginClose(account: AccountRef): Promise<{ ok: boolean; inFlight: number }> {
    return this.backends.session(sessionKeyOf(account)).beginClose();
  }

  /** The settler's view of the sessions: their best vouchers, and where chain state goes after a claim or close. */
  voucherSource(): VoucherSource {
    return {
      best: (session) => this.backends.session(session).bestVoucher(),
      inFlight: (session) => this.backends.session(session).inFlight(),
      update: async (session, channel, info) => {
        await this.backends.session(session).syncChannel(channel, info);
      },
    };
  }

  /** A failed deterministic check: the provider is never paid for this request. */
  async withholdProvider(provider: string, requestId: string, amountMicro: bigint, reason: string): Promise<boolean> {
    return (await (await this.ledgerOf(provider)).withhold(requestId, amountMicro.toString(), reason)).withheld;
  }

  /** The latest leg-2 voucher, for `GET /v1/node/vouchers`. */
  async latestVoucher(provider: string): Promise<VoucherFrame | null> {
    return (await this.ledgerOf(provider)).latest();
  }

  async providerLedger(provider: string): Promise<LedgerSnapshot> {
    return (await this.ledgerOf(provider)).snapshot();
  }

  async attachProviderChannel(provider: string, info: Leg2ChannelInfo): Promise<VoucherFrame | null> {
    const r = await (await this.ledgerOf(provider)).attachChannel(info);
    if (!r.ok) throw new PaymentError("leg2_refused", r.reason, 409);
    return r.voucher;
  }

  async markProviderChannel(provider: string, status: Leg2Status, settledMicro?: bigint): Promise<void> {
    await (await this.ledgerOf(provider)).markChannel(status, settledMicro?.toString());
  }

  async providerTopUpPlan(provider: string): Promise<TopUpPlan> {
    return (await this.ledgerOf(provider)).topUpPlan();
  }

  private sessionOf(hold: Hold): ChannelSessionApi {
    return this.backends.session(hold.session ?? `acct:${hold.account}`);
  }

  private async ledgerOf(provider: string): Promise<ProviderLedgerApi> {
    const l = this.backends.ledger(provider);
    await l.ensure(provider);
    return l;
  }

  private async open(account: AccountRef): Promise<ChannelSessionApi | { refused: { code: "unknown_channel" | "channel_refused"; reason: string } }> {
    const key = sessionKeyOf(account);
    const s = this.backends.session(key);
    await s.ensure(account.id, key);
    if (!account.session) return s;
    const v = await s.view();
    if (!v.channel) {
      if (!this.admit) return { refused: { code: "unknown_channel", reason: `channel ${account.session.channel} is not known to this gateway` } };
      const info = await this.admit(account.session.channel, account.id);
      if ("refused" in info) return { refused: { code: "channel_refused", reason: info.refused } };
      if (info.kind !== "session" || info.address !== account.session.channel) return { refused: { code: "channel_refused", reason: "admission returned a different channel" } };
      const r = await s.attachChannel(info);
      if (!r.ok) return { refused: { code: "channel_refused", reason: r.reason } };
    }
    return s;
  }
}

/** In-process backends: cores on one storage (memory by default). Used by tests and the localnet run. */
export function memoryBackends(cfg: { session?: SessionConfig; ledger: LedgerConfig; storage?: PaymentStorage }): EngineBackends & { storage: PaymentStorage } {
  const storage = cfg.storage ?? new MemoryStorage();
  const sessions = new Map<string, ChannelSessionCore>();
  const ledgers = new Map<string, ProviderLedgerCore>();
  return {
    storage,
    session(key) {
      let s = sessions.get(key);
      if (!s) sessions.set(key, (s = new ChannelSessionCore(prefixed(storage, `s/${key}/`), cfg.session)));
      return s;
    },
    ledger(provider) {
      let l = ledgers.get(provider);
      if (!l) ledgers.set(provider, (l = new ProviderLedgerCore(prefixed(storage, `l/${provider}/`), cfg.ledger)));
      return l;
    },
  };
}
