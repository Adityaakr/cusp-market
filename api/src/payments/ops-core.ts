/**
 * The settlement loop, without the Durable Object around it (`ops.ts` wraps it; scripts and tests drive it directly).
 * One `pass()`:
 *
 * - Leg 2, per provider CUSP owes: `Leg2Operator.tick` watches the channel (distributes after the provider's close),
 *   then opens or tops up within the deposit cap. A provider stays on the work list while it has a live channel.
 * - Leg 1: `Settler.tick` claims buyer vouchers (threshold or ceiling, 4 per transaction), distributes to the vault,
 *   and answers `request_close` with `settle_and_seal` inside the grace.
 *
 * Nothing here holds money: the ledgers are the books, the chain is the money, and a crashed pass just runs again.
 */
import type { SplitEntry } from "./channels";
import type { Leg2Event, Leg2Ledger, Leg2Operator } from "./leg2";
import type { Settler, SettlerEvent, VoucherSource } from "./settler";
import type { PaymentStorage } from "./storage";

export interface OpsReport {
  at: number;
  /** True when keys or RPC are missing: the pass looked at its work list and sent nothing. */
  dryRun: boolean;
  leg2: Leg2Event[];
  leg1: SettlerEvent[];
  /** Providers still on the work list after the pass. */
  providers: string[];
  /** Leg-1 channels the settler still watches. */
  channels: number;
}

export interface OpsParts {
  leg2: { operator: Leg2Operator; ledger: Leg2Ledger } | null;
  leg1: { settler: Settler; source: VoucherSource } | null;
  now?: () => number;
}

const PROV = "prov:";
const LAST = "last";

export class OpsCore {
  constructor(
    private readonly store: PaymentStorage,
    private readonly parts: OpsParts,
  ) {}

  private now(): number {
    return this.parts.now?.() ?? Date.now();
  }

  /** A provider is owed money and has no channel, or its headroom is low. */
  async wantProvider(provider: string): Promise<void> {
    if (!(await this.store.get(PROV + provider))) await this.store.put(PROV + provider, { since: this.now() });
  }

  /** A leg-1 channel attached to a session: claim its vouchers and answer its close. */
  async trackChannel(channel: string, session: string, splits: SplitEntry[], opts?: { oneRequest?: boolean }): Promise<void> {
    if (!this.parts.leg1) return;
    await this.parts.leg1.settler.track(channel, session, splits, opts);
  }

  /**
   * A buyer's cooperative close (`POST /v1/account/channel/close`): `settle_and_seal` with the best voucher, then
   * `distribute`, now. Null when leg 1 is not configured; throws when the channel is not tracked or not open.
   */
  async closeChannel(channel: string): Promise<SettlerEvent[] | null> {
    if (!this.parts.leg1) return null;
    return this.parts.leg1.settler.closeNow(channel, this.parts.leg1.source);
  }

  async providers(): Promise<string[]> {
    return [...(await this.store.list({ prefix: PROV })).keys()].map((k) => k.slice(PROV.length));
  }

  async last(): Promise<OpsReport | null> {
    return (await this.store.get<OpsReport>(LAST)) ?? null;
  }

  private running: Promise<OpsReport> | null = null;

  /** One pass at a time: a manual run during the alarm's pass joins it, or both could open a channel for one provider. */
  pass(): Promise<OpsReport> {
    this.running ??= this.runPass().finally(() => (this.running = null));
    return this.running;
  }

  private async runPass(): Promise<OpsReport> {
    const report: OpsReport = { at: this.now(), dryRun: !this.parts.leg2 && !this.parts.leg1, leg2: [], leg1: [], providers: [], channels: 0 };
    const leg2 = this.parts.leg2;
    if (leg2) {
      for (const p of await this.providers()) {
        let evs: Leg2Event[];
        try {
          evs = await leg2.operator.tick(p);
        } catch (e) {
          evs = [{ kind: "error", provider: p, channel: null, detail: { message: e instanceof Error ? e.message : String(e) } }];
        }
        report.leg2.push(...evs);
        const plan = await leg2.ledger.providerTopUpPlan(p);
        const snap = await leg2.ledger.providerLedger(p);
        // A provider with a live channel stays on the list so the close-watch sees its close (one account read a
        // pass); it leaves once its channel is closed and nothing is owed.
        const settledDown = plan.openDepositMicro === "0" && plan.topUpMicro === "0" && (!snap.channel || snap.channel.status === "closed");
        if (settledDown && !evs.some((e) => e.kind === "error")) await this.store.delete(PROV + p);
      }
    }
    if (this.parts.leg1) {
      report.leg1 = await this.parts.leg1.settler.tick(this.parts.leg1.source);
      report.channels = (await this.parts.leg1.settler.tracked()).filter((t) => !t.done).length;
    }
    report.providers = await this.providers();
    await this.store.put(LAST, report);
    return report;
  }
}
