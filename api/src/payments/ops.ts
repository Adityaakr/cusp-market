/**
 * `PaymentsOps`: the one Durable Object that moves money on chain (`idFromName("ops")`). It runs `OpsCore` on its own
 * alarm, so no request waits for a transaction. `ProviderLedger` calls `wantProvider` when a credit finds no channel
 * or low headroom; `AccountLedger` calls `trackChannel` when it attaches a buyer channel.
 *
 * Secrets (hex 32-byte ed25519 seeds): `TREASURY_KEY` funds leg-2 channels and pays their fees; `LIFECYCLE_KEY` is
 * the leg-1 payee (signs `settle_and_seal`) and pays leg-1 fees; `ROUTER_KEY` (or `GATEWAY_KEY`) is the leg-2 voucher
 * signer, whose public key the channels name; `SOLANA_RPC_URL` is the keyed RPC. Vars: `LEG2_MINT`, `PAYMENTS_CLUSTER` (`devnet`),
 * `LEG2_MAX_DEPOSIT_MICRO`, `PAYMENTS_OPS_INTERVAL_SECS` (default 60), `PC_TREASURY_OWNER` (default: the cluster's).
 * Missing keys or RPC: each pass is a dry run that keeps the work list and sends nothing.
 */
import { DurableObject } from "cloudflare:workers";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { TREASURY_OWNER, type SplitEntry } from "./channels";
import { sessionLocation } from "./do-backends";
import { Leg2Operator, type Leg2Ledger } from "./leg2";
import { doStorage, seedFromHex, type PaymentsEnv } from "./ledger";
import { paymentMints } from "./mints";
import { recordSettlements } from "../network";
import { OpsCore, type OpsReport } from "./ops-core";
import type { Leg2ChannelInfo, Leg2Status, LedgerSnapshot, TopUpPlan } from "./provider-ledger";
import { Settler, type VoucherSource } from "./settler";
import { JsonRpc, keySigner } from "./solana";
import { prefixed } from "./storage";
import type { ChannelVoucher, VoucherFrame } from "./types";

interface ProviderLedgerRpc {
  snapshot(provider: string): Promise<LedgerSnapshot>;
  topUpPlan(provider: string): Promise<TopUpPlan>;
  attachChannel(provider: string, info: Leg2ChannelInfo): Promise<{ ok: true; voucher: VoucherFrame | null } | { ok: false; reason: string }>;
  markChannel(provider: string, status: Leg2Status, settledMicro?: string): Promise<void>;
}
interface AccountLedgerRpc {
  bestVoucher(account: string, session?: string): Promise<ChannelVoucher | null>;
  syncChannel(account: string, address: string, info: { depositMicro: string; settledMicro: string; status: "open" | "closing" | "closed" }, session?: string): Promise<boolean>;
  inFlight(account: string, session?: string): Promise<number>;
}
interface Namespace<T> {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): T;
}

export interface OpsEnv extends PaymentsEnv {
  SOLANA_RPC_URL?: string;
  PAYMENTS_CLUSTER?: string;
  LEG2_MINT?: string;
  PAYMENT_MINTS?: string;
  /** provider_payout holds each provider's chosen payout mint. */
  DB?: D1Database;
  TREASURY_KEY?: string;
  LIFECYCLE_KEY?: string;
  PC_TREASURY_OWNER?: string;
  PAYMENTS_OPS_INTERVAL_SECS?: string;
  /** Claim a leg-1 channel once this much is unsettled (micro-USDC, default 1 USDC)… */
  PAYMENTS_SETTLE_AT_MICRO?: string;
  /** …or once its oldest unsettled voucher is this old (seconds, default 900). */
  PAYMENTS_MAX_UNSETTLED_SECS?: string;
  PROVIDER_LEDGER?: unknown;
  LEDGER?: unknown;
  /** The node connections (one per receipt key), to hand a cron-signed leg-2 voucher to a connected node. */
  PROVIDERS?: unknown;
}

/** A provider's chosen payout mint (provider_payout), or null for the default. */
export async function payoutMintOf(db: D1Database | undefined, provider: string): Promise<string | null> {
  if (!db) return null;
  const r = await db.prepare("SELECT mint FROM provider_payout WHERE provider = ?").bind(provider).first<{ mint: string }>();
  return r?.mint ?? null;
}

/**
 * Hand a leg-2 voucher to every connected node of the provider (endpoints in D1, one connection object per receipt
 * key). The node keeps the highest voucher, so a duplicate is harmless.
 */
export async function deliverVoucher(env: Pick<OpsEnv, "DB" | "PROVIDERS">, provider: string, voucher: VoucherFrame): Promise<void> {
  const ns = env.PROVIDERS as { get(id: unknown): { fetch(url: string, init: RequestInit): Promise<Response> }; idFromName(n: string): unknown } | undefined;
  if (!env.DB || !ns) return;
  const rows = await env.DB.prepare("SELECT DISTINCT signer FROM endpoints WHERE provider = ? AND connected = 1").bind(provider).all<{ signer: string }>();
  await Promise.all(
    (rows.results ?? []).map((r) =>
      ns.get(ns.idFromName(r.signer)).fetch(`https://provider/voucher?signer=${r.signer}`, { method: "POST", body: JSON.stringify({ provider, voucher }) }).catch(() => undefined),
    ),
  );
}

export const OPS_OBJECT = "ops";

export { sessionLocation };

export function treasuryOwnerFor(env: Pick<OpsEnv, "PC_TREASURY_OWNER" | "PAYMENTS_CLUSTER">): string {
  return env.PC_TREASURY_OWNER ?? (env.PAYMENTS_CLUSTER === "mainnet" ? TREASURY_OWNER.mainnet : TREASURY_OWNER.devnet);
}

export class PaymentsOps extends DurableObject<OpsEnv> {
  private readonly core: OpsCore;

  constructor(ctx: DurableObjectState, env: OpsEnv) {
    super(ctx, env);
    const store = doStorage(ctx.storage);
    const rpc = env.SOLANA_RPC_URL ? new JsonRpc(env.SOLANA_RPC_URL) : null;
    const treasury = seedFromHex(env.TREASURY_KEY, "TREASURY_KEY");
    const lifecycle = seedFromHex(env.LIFECYCLE_KEY, "LIFECYCLE_KEY");
    const router = seedFromHex(env.ROUTER_KEY ?? env.GATEWAY_KEY, "ROUTER_KEY");
    const treasuryOwner = treasuryOwnerFor(env);
    const maxDeposit = env.LEG2_MAX_DEPOSIT_MICRO && /^\d+$/.test(env.LEG2_MAX_DEPOSIT_MICRO) ? BigInt(env.LEG2_MAX_DEPOSIT_MICRO) : undefined;
    let leg2: ConstructorParameters<typeof OpsCore>[1]["leg2"] = null;
    if (rpc && treasury && router && env.LEG2_MINT && env.PROVIDER_LEDGER) {
      const ledger = providerLedgers(env.PROVIDER_LEDGER as Namespace<ProviderLedgerRpc>);
      const signer = keySigner(treasury.seed);
      leg2 = { ledger, operator: new Leg2Operator(ledger, { rpc, treasury: signer, feePayer: signer, routerSigner: publicKeyOf(router), mint: env.LEG2_MINT, mints: paymentMints(env), payoutMint: (provider) => payoutMintOf(env.DB, provider), deliver: (provider, voucher) => deliverVoucher(env, provider, voucher), treasuryOwner, maxDepositMicro: maxDeposit, store: prefixed(store, "leg2/") }) };
    }
    let leg1: ConstructorParameters<typeof OpsCore>[1]["leg1"] = null;
    if (rpc && lifecycle && env.LEDGER) {
      const signer = keySigner(lifecycle.seed);
      const settleAt = env.PAYMENTS_SETTLE_AT_MICRO && /^\d+$/.test(env.PAYMENTS_SETTLE_AT_MICRO) ? BigInt(env.PAYMENTS_SETTLE_AT_MICRO) : undefined;
      const maxAge = Number(env.PAYMENTS_MAX_UNSETTLED_SECS);
      leg1 = {
        settler: new Settler(prefixed(store, "settler/"), { rpc, payee: signer, feePayer: signer, treasuryOwner, settleAtMicro: settleAt, maxUnsettledAgeMs: Number.isFinite(maxAge) && maxAge > 0 ? maxAge * 1000 : undefined }),
        source: accountVouchers(env.LEDGER as Namespace<AccountLedgerRpc>),
      };
    }
    this.core = new OpsCore(prefixed(store, "ops/"), { leg2, leg1 });
  }

  private intervalMs(): number {
    const s = Number(this.env.PAYMENTS_OPS_INTERVAL_SECS ?? 60);
    return (Number.isFinite(s) && s >= 10 ? s : 60) * 1000;
  }

  private async wake(inMs: number): Promise<void> {
    const cur = await this.ctx.storage.getAlarm();
    const at = Date.now() + inMs;
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  async wantProvider(provider: string): Promise<void> {
    await this.core.wantProvider(provider);
    await this.wake(2_000);
  }

  async trackChannel(channel: string, session: string, splits: SplitEntry[], opts?: { oneRequest?: boolean }): Promise<void> {
    await this.core.trackChannel(channel, session, splits, opts);
    await this.wake(this.intervalMs());
  }

  /** A buyer's cooperative close, now; the settlement it makes is recorded like a pass's. */
  async closeChannel(channel: string): Promise<{ ok: true; events: unknown[] } | { ok: false; reason: string }> {
    try {
      const events = await this.core.closeChannel(channel);
      if (!events) return { ok: false, reason: "leg-1 settlement is not configured on this gateway" };
      await recordSettlements((this.env as { DB?: D1Database }).DB, { at: Date.now(), dryRun: false, leg2: [], leg1: events, providers: [], channels: 0 }).catch(() => undefined);
      return { ok: true, events };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Keep the pass's transactions for GET /v1/network/ledger (D1 `settlements`); a failure never stops payments. */
  private async record(report: OpsReport): Promise<OpsReport> {
    await recordSettlements((this.env as { DB?: D1Database }).DB, report).catch((e: unknown) => console.error("record settlements", String(e)));
    return report;
  }

  async status(): Promise<{ last: OpsReport | null; providers: string[]; nextAlarm: number | null }> {
    return { last: await this.core.last(), providers: await this.core.providers(), nextAlarm: await this.ctx.storage.getAlarm() };
  }

  /** One pass now (admin endpoint). */
  async runNow(): Promise<OpsReport> {
    return this.record(await this.core.pass());
  }

  async alarm(): Promise<void> {
    try {
      await this.record(await this.core.pass());
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + this.intervalMs());
    }
  }
}

function providerLedgers(ns: Namespace<ProviderLedgerRpc>): Leg2Ledger {
  const stub = (p: string) => ns.get(ns.idFromName(p));
  return {
    providerLedger: (p) => stub(p).snapshot(p),
    providerTopUpPlan: (p) => stub(p).topUpPlan(p),
    attachProviderChannel: async (p, info) => {
      const r = await stub(p).attachChannel(p, info);
      if (!r.ok) throw new Error(r.reason);
      return r.voucher;
    },
    markProviderChannel: (p, status, settled) => stub(p).markChannel(p, status, settled?.toString()),
  };
}

function accountVouchers(ns: Namespace<AccountLedgerRpc>): VoucherSource {
  const at = (session: string) => {
    const loc = sessionLocation(session);
    return { stub: ns.get(ns.idFromName(loc.name)), loc };
  };
  return {
    best: (session) => {
      const { stub, loc } = at(session);
      return stub.bestVoucher(loc.account, loc.session);
    },
    inFlight: (session) => {
      const { stub, loc } = at(session);
      return stub.inFlight(loc.account, loc.session);
    },
    update: async (session, channel, info) => {
      const { stub, loc } = at(session);
      await stub.syncChannel(loc.account, channel, info, loc.session);
    },
  };
}
