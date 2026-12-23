/**
 * AccountLedger: one Durable Object per account. Holds the account's starter credits, its open holds and what it
 * has spent, so concurrent requests from one account cannot overspend. Every call is idempotent by request id.
 */
import { DurableObject } from "cloudflare:workers";

import type { BalanceView, Capture, Hold, HoldResult } from "./types";

interface HoldRow {
  amount: string;
  at: number;
}

interface CaptureRow {
  billed: string;
  at: number;
}

const HOLD_TTL_MS = 15 * 60_000;

export class AccountLedger extends DurableObject {
  private async state(): Promise<{ credits: bigint; spent: bigint; starter: boolean }> {
    const [credits, spent, starter] = await Promise.all([this.ctx.storage.get<string>("credits"), this.ctx.storage.get<string>("spent"), this.ctx.storage.get<boolean>("starter")]);
    return { credits: BigInt(credits ?? "0"), spent: BigInt(spent ?? "0"), starter: !!starter };
  }

  private async holds(): Promise<Map<string, HoldRow>> {
    const m = await this.ctx.storage.list<HoldRow>({ prefix: "hold:" });
    const now = Date.now();
    const out = new Map<string, HoldRow>();
    for (const [k, v] of m) {
      if (now - v.at > HOLD_TTL_MS) await this.ctx.storage.delete(k);
      else out.set(k.slice(5), v);
    }
    return out;
  }

  private async held(): Promise<bigint> {
    let s = 0n;
    for (const h of (await this.holds()).values()) s += BigInt(h.amount);
    return s;
  }

  async grantStarter(account: string, amountMicro: string): Promise<BalanceView> {
    const s = await this.state();
    if (!s.starter) {
      await this.ctx.storage.put({ credits: (s.credits + BigInt(amountMicro)).toString(), starter: true, account });
    }
    return this.view(account);
  }

  /** Test and admin top-up of credits (devnet test value only). */
  async addCredits(account: string, amountMicro: string): Promise<BalanceView> {
    const s = await this.state();
    await this.ctx.storage.put({ credits: (s.credits + BigInt(amountMicro)).toString(), account });
    return this.view(account);
  }

  async hold(account: string, requestId: string, amountMicro: string): Promise<HoldResult> {
    const existing = await this.ctx.storage.get<HoldRow>(`hold:${requestId}`);
    if (existing) return { ok: true, hold: { requestId, account, mode: "credits", amountMicro: existing.amount } };
    const s = await this.state();
    const available = s.credits - (await this.held());
    const need = BigInt(amountMicro);
    if (available < need) return { ok: false, availableMicro: (available < 0n ? 0n : available).toString(), neededMicro: need.toString() };
    await this.ctx.storage.put(`hold:${requestId}`, { amount: amountMicro, at: Date.now() } satisfies HoldRow);
    return { ok: true, hold: { requestId, account, mode: "credits", amountMicro } };
  }

  /** Bill the actual cost against the hold. Usage above the hold is billed up to what the account still has. */
  async capture(hold: Hold, actualMicro: string): Promise<Capture> {
    const done = await this.ctx.storage.get<CaptureRow>(`cap:${hold.requestId}`);
    if (done) return { requestId: hold.requestId, billedMicro: done.billed, mode: "credits", channel: null, cumulativeMicro: null };
    const s = await this.state();
    const row = await this.ctx.storage.get<HoldRow>(`hold:${hold.requestId}`);
    const otherHeld = (await this.held()) - BigInt(row?.amount ?? "0");
    const room = s.credits - otherHeld;
    let billed = BigInt(actualMicro);
    if (billed > room) billed = room > 0n ? room : 0n;
    await this.ctx.storage.delete(`hold:${hold.requestId}`);
    await this.ctx.storage.put({ credits: (s.credits - billed).toString(), spent: (s.spent + billed).toString(), [`cap:${hold.requestId}`]: { billed: billed.toString(), at: Date.now() } satisfies CaptureRow });
    return { requestId: hold.requestId, billedMicro: billed.toString(), mode: "credits", channel: null, cumulativeMicro: null };
  }

  async release(hold: Hold): Promise<void> {
    await this.ctx.storage.delete(`hold:${hold.requestId}`);
  }

  async view(account: string): Promise<BalanceView> {
    const s = await this.state();
    return { account, creditsMicro: s.credits.toString(), heldMicro: (await this.held()).toString(), spentMicro: s.spent.toString(), starterGranted: s.starter };
  }
}
