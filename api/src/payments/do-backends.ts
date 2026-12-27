/**
 * The engine's backends in a Worker: each `ChannelSession` is an `AccountLedger` Durable Object and each provider's
 * ledger a `ProviderLedger` Durable Object (`ledger.ts`). The engine stays the same as with `memoryBackends`.
 *
 * Object names: `acct:<id>` lives in the object named `<id>` (as the rest of the API addresses accounts); a session
 * channel `chan:<c>` lives in the object named `chan:<c>`.
 */
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

import type { AttachResult, ChannelInfo } from "./channel-session";
import type { ChannelSessionApi, EngineBackends, ProviderLedgerApi } from "./engine";
import type { Leg2ChannelInfo, Leg2Status, LedgerSnapshot, TopUpPlan } from "./provider-ledger";
import type { BalanceView, Capture, ChannelVoucher, Hold, HoldResult, QuoteResult, SpendCaps } from "./types";

export function sessionLocation(session: string): { name: string; account: string; session?: string } {
  if (session.startsWith("chan:")) return { name: session, account: session.slice(5), session };
  if (session.startsWith("acct:")) return { name: session.slice(5), account: session.slice(5) };
  return { name: session, account: session };
}

type SyncInfo = { depositMicro: string; settledMicro: string; status: "open" | "closing" | "closed" };

/** The `AccountLedger` RPC surface the engine uses. */
export interface AccountLedgerStub {
  grantStarter(account: string, amountMicro: string): Promise<BalanceView>;
  addCredits(account: string, amountMicro: string): Promise<BalanceView>;
  quote(account: string, amountMicro: string, opts?: { session?: string; voucher?: ChannelVoucher | null }): Promise<QuoteResult>;
  hold(account: string, requestId: string, amountMicro: string, opts?: { session?: string; voucher?: ChannelVoucher | null; flat?: boolean; caps?: SpendCaps }): Promise<HoldResult>;
  capture(hold: Hold, actualMicro: string): Promise<Capture>;
  release(hold: Hold): Promise<void>;
  view(account: string, session?: string): Promise<BalanceView>;
  attachChannel(account: string, info: ChannelInfo, session?: string): Promise<AttachResult>;
  bestVoucher(account: string, session?: string): Promise<ChannelVoucher | null>;
  useNonce(account: string, signer: string, nonce: string, session?: string, ttlSecs?: number): Promise<boolean>;
  syncChannel(account: string, address: string, info: SyncInfo, session?: string): Promise<boolean>;
  inFlight(account: string, session?: string): Promise<number>;
  beginClose(account: string, session?: string): Promise<{ ok: boolean; inFlight: number }>;
}

/** The `ProviderLedger` RPC surface the engine uses. */
export interface ProviderLedgerStub {
  credit(provider: string, requestId: string, amountMicro: string): Promise<VoucherFrame | null>;
  withhold(provider: string, requestId: string, amountMicro: string, reason: string): Promise<boolean>;
  latest(provider: string): Promise<VoucherFrame | null>;
  snapshot(provider: string): Promise<LedgerSnapshot>;
  attachChannel(provider: string, info: Leg2ChannelInfo): Promise<{ ok: true; voucher: VoucherFrame | null } | { ok: false; reason: string }>;
  markChannel(provider: string, status: Leg2Status, settledMicro?: string): Promise<void>;
  topUpPlan(provider: string): Promise<TopUpPlan>;
}

export interface Namespace<T> {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): T;
}

export function doBackends(env: { LEDGER: unknown; PROVIDER_LEDGER: unknown }): EngineBackends {
  const accounts = env.LEDGER as Namespace<AccountLedgerStub>;
  const providers = env.PROVIDER_LEDGER as Namespace<ProviderLedgerStub>;
  return {
    session(key: string): ChannelSessionApi {
      const loc = sessionLocation(key);
      const stub = accounts.get(accounts.idFromName(loc.name));
      const a = loc.account;
      const s = loc.session;
      const holdRef = (requestId: string) => ({ account: a, requestId, ...(s ? { session: s } : {}) }) as Hold;
      return {
        ensure: async () => undefined, // every AccountLedger call ensures its state first
        grantStarter: (amount) => stub.grantStarter(a, amount),
        grantCredits: (amount) => stub.addCredits(a, amount),
        attachChannel: (info) => stub.attachChannel(a, info, s),
        quote: (amount, voucher) => stub.quote(a, amount, { session: s, voucher: voucher ?? null }),
        hold: (requestId, amount, voucher, opts) => stub.hold(a, requestId, amount, { session: s, voucher: voucher ?? null, flat: opts?.flat, ...(opts?.caps ? { caps: opts.caps } : {}) }),
        capture: async (requestId, actual) => ({ ok: true as const, ...(await stub.capture(holdRef(requestId), actual)) }),
        release: async (requestId) => (await stub.release(holdRef(requestId)), true),
        bestVoucher: () => stub.bestVoucher(a, s),
        syncChannel: (address, info) => stub.syncChannel(a, address, info, s),
        inFlight: () => stub.inFlight(a, s),
        beginClose: () => stub.beginClose(a, s),
        view: () => stub.view(a, s),
        useNonce: (signer, nonce, ttlSecs) => stub.useNonce(a, signer, nonce, s, ttlSecs),
      };
    },
    ledger(provider: string): ProviderLedgerApi {
      const stub = providers.get(providers.idFromName(provider));
      return {
        ensure: async () => undefined,
        attachChannel: (info) => stub.attachChannel(provider, info),
        markChannel: (status, settled) => stub.markChannel(provider, status, settled),
        credit: async (requestId, amount) => ({ voucher: await stub.credit(provider, requestId, amount), replay: false, withheld: false }),
        withhold: async (requestId, amount, reason) => ({ withheld: await stub.withhold(provider, requestId, amount, reason) }),
        latest: () => stub.latest(provider),
        snapshot: () => stub.snapshot(provider),
        topUpPlan: () => stub.topUpPlan(provider),
      };
    },
  };
}
