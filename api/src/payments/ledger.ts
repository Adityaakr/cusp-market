/**
 * The payment Durable Objects.
 *
 * - `AccountLedger`: one per account (`idFromName(account)`) or per session channel (`idFromName("chan:" +
 *   channel)`). It runs `ChannelSessionCore` on the object's own storage: starter credits, the operator-mode channel
 *   or the session channel, holds, captures. Concurrent requests from one payer cannot overspend, and every call is
 *   idempotent by request id.
 * - `ProviderLedger`: one per provider authority (`idFromName(provider)`). It runs `ProviderLedgerCore`: what CUSP
 *   owes the provider, and the router-key vouchers on its leg-2 channel. While the provider is on probation it also
 *   meters its daily cap (verifier/probation-cap.ts).
 *
 * Keys come from Worker secrets: `OPERATOR_KEY` signs operator-mode vouchers, `ROUTER_KEY` signs leg-2 vouchers
 * (both hex 32-byte ed25519 seeds; `GATEWAY_KEY` is the fallback on devnet until they are split).
 */
import { DurableObject } from "cloudflare:workers";

import { verifierAccounts } from "../referrals/rules";
import { ProbationCapCore, routedSince, type Reservation } from "../verifier/probation-cap";
import { leg1Splits } from "./admission";
import { ChannelSessionCore, type AttachResult, type CaptureResult, type ChannelInfo } from "./channel-session";
import { ProviderLedgerCore, type Leg2ChannelInfo, type Leg2Status, type LedgerSnapshot, type TopUpPlan } from "./provider-ledger";
import type { PaymentStorage } from "./storage";
import type { BalanceView, Capture, ChannelVoucher, Hold, HoldResult, KeySpend, KeyState, QuoteResult, SpendCaps, VoucherFrame } from "./types";

/** The Worker vars and secrets the payment objects read. */
export interface PaymentsEnv {
  GATEWAY_KEY?: string;
  OPERATOR_KEY?: string;
  ROUTER_KEY?: string;
  /** Operator-mode deposit cap, micro-USDC (default 5 USDC). */
  OPERATOR_DEPOSIT_CAP_MICRO?: string;
  /** Leg-2 deposit cap per provider, micro-USDC (default 20 USDC). */
  LEG2_MAX_DEPOSIT_MICRO?: string;
  /** The settlement loop (`PaymentsOps`, one object named "ops"). Unbound: nothing is settled on chain. */
  PAYMENTS_OPS?: unknown;
  /** Owner of the settlement vault: leg-1 channels split 100% to it. */
  PAYMENTS_VAULT?: string;
  /** The request log and the verifier's own accounts: the day's starting point for a probation cap. */
  DB?: D1Database;
  VERIFIER_ACCOUNTS?: string;
}

interface OpsStub {
  wantProvider(provider: string): Promise<void>;
  trackChannel(channel: string, session: string, splits: { recipient: string; bps: number }[]): Promise<void>;
}

function opsOf(env: PaymentsEnv): OpsStub | null {
  const ns = env.PAYMENTS_OPS as { idFromName(n: string): DurableObjectId; get(id: DurableObjectId): OpsStub } | undefined;
  return ns ? ns.get(ns.idFromName("ops")) : null;
}

export function seedFromHex(hex: string | undefined, name: string): { seed: Uint8Array } | undefined {
  if (!hex) return undefined;
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`${name} must be 64 hex characters (a 32-byte ed25519 seed)`);
  return { seed: Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16))) };
}

const optBig = (s: string | undefined) => (s && /^\d+$/.test(s) ? BigInt(s) : undefined);

/** Durable Object storage as `PaymentStorage`. */
export function doStorage(storage: DurableObjectStorage): PaymentStorage {
  return {
    get: <T>(key: string) => storage.get<T>(key),
    put: <T>(key: string, value: T) => storage.put(key, value),
    putAll: (entries: Record<string, unknown>) => storage.put(entries),
    delete: (key: string) => storage.delete(key),
    list: <T>(o: { prefix: string }) => storage.list<T>({ prefix: o.prefix }),
  };
}

export class AccountLedger extends DurableObject<PaymentsEnv> {
  private readonly core: ChannelSessionCore;

  constructor(ctx: DurableObjectState, env: PaymentsEnv) {
    super(ctx, env);
    this.core = new ChannelSessionCore(doStorage(ctx.storage), {
      operatorKey: seedFromHex(env.OPERATOR_KEY ?? env.GATEWAY_KEY, "OPERATOR_KEY"),
      operatorDepositCapMicro: optBig(env.OPERATOR_DEPOSIT_CAP_MICRO),
    });
  }

  private async ready(account: string, session?: string): Promise<ChannelSessionCore> {
    await this.core.ensure(account, session ?? `acct:${account}`);
    return this.core;
  }

  /** Grant the starter credits once (sign-in). */
  async grantStarter(account: string, amountMicro: string): Promise<BalanceView> {
    return (await this.ready(account)).grantStarter(amountMicro);
  }

  /** Test and admin top-up of credits (devnet test value only). */
  async addCredits(account: string, amountMicro: string): Promise<BalanceView> {
    return (await this.ready(account)).grantCredits(amountMicro);
  }

  async quote(account: string, amountMicro: string, opts: { session?: string; voucher?: ChannelVoucher | null } = {}): Promise<QuoteResult> {
    return (await this.ready(account, opts.session)).quote(amountMicro, opts.voucher ?? null);
  }

  /** Reserve the worst case. Session mode passes the channel's session key and the request's voucher. */
  async hold(account: string, requestId: string, amountMicro: string, opts: { session?: string; voucher?: ChannelVoucher | null; flat?: boolean; caps?: SpendCaps } = {}): Promise<HoldResult> {
    return (await this.ready(account, opts.session)).hold(requestId, amountMicro, opts.voucher ?? null, { ...(opts.flat ? { flat: true } : {}), ...(opts.caps ? { caps: opts.caps } : {}) });
  }

  /** Bill the actual cost (at most the hold). Replaying a capture returns the first one. */
  async capture(hold: Hold, actualMicro: string): Promise<Capture> {
    const r: CaptureResult = await (await this.ready(hold.account, hold.session)).capture(hold.requestId, actualMicro);
    if (!r.ok) {
      // Nothing to bill: the hold was released or expired. Billing 0 is the safe answer for the buyer.
      return { requestId: hold.requestId, billedMicro: "0", mode: hold.mode, channel: hold.channel ?? null, cumulativeMicro: null, capped: false, replay: false };
    }
    const { ok: _ok, ...capture } = r;
    return capture;
  }

  async release(hold: Hold): Promise<void> {
    await (await this.ready(hold.account, hold.session)).release(hold.requestId);
  }

  async view(account: string, session?: string): Promise<BalanceView> {
    return (await this.ready(account, session)).view();
  }

  /** What API keys spent here, by ledger key id: on this account's credits, or on a session channel. */
  async keySpend(account: string, keys: string[], session?: string): Promise<Record<string, KeySpend & { whole: boolean }>> {
    return (await this.ready(account, session)).keySpend(keys);
  }

  async seedKeys(account: string, totals: Record<string, string>): Promise<void> {
    await (await this.ready(account)).seedKeys(totals);
  }

  /** Take from a key's allowance for a request paid from the agent's own channel, and settle what it was billed. */
  async drawAllowance(account: string, key: string, requestId: string, amountMicro: string): Promise<{ ok: boolean; leftMicro: string }> {
    return (await this.ready(account)).drawAllowance(key, requestId, amountMicro);
  }

  async settleAllowance(account: string, key: string, requestId: string, billedMicro: string): Promise<void> {
    await (await this.ready(account)).settleAllowance(key, requestId, billedMicro);
  }

  /** Pause, revoke or stop an API key (or `*`, all of them) at once: its next hold is refused. */
  async setKeyState(account: string, key: string, patch: KeyState): Promise<KeyState> {
    return (await this.ready(account)).setKeyState(key, patch);
  }

  /** Attach an admitted channel, or refresh it from chain (top-up, settled watermark, closing). */
  async attachChannel(account: string, info: ChannelInfo, session?: string): Promise<AttachResult> {
    const r = await (await this.ready(account, session)).attachChannel(info);
    const ops = opsOf(this.env);
    if (r.ok && ops && this.env.PAYMENTS_VAULT) {
      // The settlement loop claims this channel's vouchers and answers its close.
      this.ctx.waitUntil(ops.trackChannel(info.address, session ?? `acct:${account}`, leg1Splits(this.env.PAYMENTS_VAULT)).catch(() => undefined));
    }
    return r;
  }

  async bestVoucher(account: string, session?: string): Promise<ChannelVoucher | null> {
    return (await this.ready(account, session)).bestVoucher();
  }

  async useNonce(account: string, signer: string, nonce: string, session?: string, ttlSecs?: number): Promise<boolean> {
    return (await this.ready(account, session)).useNonce(signer, nonce, ttlSecs);
  }

  async inFlight(account: string, session?: string): Promise<number> {
    return (await this.ready(account, session)).inFlight();
  }

  async beginClose(account: string, session?: string): Promise<{ ok: boolean; inFlight: number }> {
    return (await this.ready(account, session)).beginClose();
  }

  /** Chain state after a settle, top-up, `request_close` or close (from the settler or the chain sync cron). */
  async syncChannel(account: string, address: string, info: { depositMicro: string; settledMicro: string; status: "open" | "closing" | "closed" }, session?: string): Promise<boolean> {
    return (await this.ready(account, session)).syncChannel(address, info);
  }
}

export class ProviderLedger extends DurableObject<PaymentsEnv> {
  private readonly core: ProviderLedgerCore;
  private probation: ProbationCapCore | null = null;

  constructor(ctx: DurableObjectState, env: PaymentsEnv) {
    super(ctx, env);
    const routerKey = seedFromHex(env.ROUTER_KEY ?? env.GATEWAY_KEY, "ROUTER_KEY");
    if (!routerKey) throw new Error("ProviderLedger needs ROUTER_KEY (or GATEWAY_KEY on devnet)");
    this.core = new ProviderLedgerCore(doStorage(ctx.storage), { routerKey, maxDepositMicro: optBig(env.LEG2_MAX_DEPOSIT_MICRO) });
  }

  private async ready(provider: string): Promise<ProviderLedgerCore> {
    await this.core.ensure(provider);
    return this.core;
  }

  /** Credit a checked response; returns the voucher frame to push to the node, if any. */
  async credit(provider: string, requestId: string, amountMicro: string): Promise<VoucherFrame | null> {
    const core = await this.ready(provider);
    const r = await core.credit(requestId, amountMicro);
    const ops = opsOf(this.env);
    if (ops) {
      const plan = await core.topUpPlan();
      // No channel yet, or headroom low: wake the settlement loop to open or top up.
      if (plan.openDepositMicro !== "0" || plan.topUpMicro !== "0") this.ctx.waitUntil(ops.wantProvider(provider).catch(() => undefined));
    }
    return r.voucher;
  }

  async withhold(provider: string, requestId: string, amountMicro: string, reason: string): Promise<boolean> {
    return (await (await this.ready(provider)).withhold(requestId, amountMicro, reason)).withheld;
  }

  /** A verifier recount of a credited request: see ProviderLedgerCore.clawback. */
  async clawback(provider: string, requestId: string, amountMicro: string, reason: string): Promise<{ clawedMicro: string; fromOwedMicro: string; debtMicro: string; replay: boolean }> {
    return (await this.ready(provider)).clawback(requestId, amountMicro, reason);
  }

  async useNonce(provider: string, signer: string, nonce: string): Promise<boolean> {
    return (await this.ready(provider)).useNonce(signer, nonce);
  }

  async latest(provider: string): Promise<VoucherFrame | null> {
    return (await this.ready(provider)).latest();
  }

  async snapshot(provider: string): Promise<LedgerSnapshot> {
    return (await this.ready(provider)).snapshot();
  }

  async attachChannel(provider: string, info: Leg2ChannelInfo): Promise<{ ok: true; voucher: VoucherFrame | null } | { ok: false; reason: string }> {
    return (await this.ready(provider)).attachChannel(info);
  }

  async markChannel(provider: string, status: Leg2Status, settledMicro?: string): Promise<void> {
    return (await this.ready(provider)).markChannel(status, settledMicro);
  }

  async topUpPlan(provider: string): Promise<TopUpPlan> {
    return (await this.ready(provider)).topUpPlan();
  }

  private probationOf(provider: string): ProbationCapCore {
    const db = this.env.DB;
    if (!db) throw new Error("the probation cap needs the request log (DB)");
    return (this.probation ??= new ProbationCapCore(doStorage(this.ctx.storage), (midnight) => routedSince(db, provider, verifierAccounts(this.env), midnight)));
  }

  /** Before a request goes to a provider on probation: take its hold from the day's cap, or say what is left. */
  async reserveProbation(provider: string, requestId: string, amountMicro: string, capMicro: string, until: number): Promise<Reservation> {
    return this.probationOf(provider).reserve(requestId, amountMicro, capMicro, until);
  }

  /** The request ended, billed this much (0: it failed, or never reached the node). */
  async settleProbation(provider: string, requestId: string, billedMicro: string, acceptedAt: number): Promise<void> {
    await this.probationOf(provider).settle(requestId, billedMicro, acceptedAt);
  }
}
