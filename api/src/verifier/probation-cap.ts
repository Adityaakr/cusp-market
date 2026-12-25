/**
 * The probation cap's meter (docs/spec.md section 9): what was routed today to one provider on probation, plus what the
 * requests now running may still cost. It runs in the provider's `ProviderLedger` object, so two requests at once cannot
 * both take the last of the cap. A request reserves its hold (it is never billed more) before it is sent, and what it
 * was billed replaces the reservation when it ends. standing.ts reads the same total from the request log, a few
 * seconds late: that is what pages show and what keeps a provider out of the candidates once its cap is used.
 *
 * The verifier's own test requests take nothing from the cap, as they count for nothing else about a provider's traffic.
 */
import { Mutex, type PaymentStorage } from "../payments/storage";

export const DAY_MS = 86_400_000;
/** Kept this long past a request's deadline, in case its end is never reported. */
export const RESERVATION_GRACE_MS = 60_000;
const KEY = "probation";

interface Stored {
  /** UTC day number. */
  day: number;
  spent: string;
  open: Record<string, { amount: string; until: number }>;
}

/** One per node tried: a request that moves on to the provider's next node must not free that one's share. */
export const reservationId = (requestId: string, signer: string) => `${requestId}|${signer}`;

export type Reservation = { ok: true } | { ok: false; leftMicro: string };

/** Billed to the provider's buyers since `midnight`, from the request log, without the verifier's accounts. */
export async function routedSince(db: D1Database, provider: string, verifierAccounts: string[], midnight: number): Promise<bigint> {
  const row = await db
    .prepare("SELECT COALESCE(SUM(CAST(billed_micro AS INTEGER)), 0) AS spent FROM requests WHERE provider = ? AND created_at >= ? AND account NOT IN (SELECT value FROM json_each(?))")
    .bind(provider, midnight, JSON.stringify(verifierAccounts))
    .first<{ spent: number }>();
  return BigInt(Math.round(Number(row?.spent ?? 0)));
}

export class ProbationCapCore {
  private readonly lock = new Mutex();

  constructor(
    private readonly storage: PaymentStorage,
    /** The day's spend so far, from the request log: read once, when the day's first request arrives. */
    private readonly spentSince: (midnight: number) => Promise<bigint>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Take `amountMicro` of the cap for a request, or say how much is left. Reserving twice for one id changes nothing. */
  reserve(id: string, amountMicro: string, capMicro: string, until: number): Promise<Reservation> {
    return this.lock.run(async () => {
      const now = this.now();
      const day = Math.floor(now / DAY_MS);
      let s = await this.storage.get<Stored>(KEY);
      if (!s || s.day !== day) s = { day, spent: (await this.spentSince(day * DAY_MS)).toString(), open: {} };
      for (const [k, r] of Object.entries(s.open)) if (r.until <= now) delete s.open[k];
      const others = Object.entries(s.open).reduce((n, [k, r]) => (k === id ? n : n + BigInt(r.amount)), BigInt(s.spent));
      const left = BigInt(capMicro) - others;
      const ok = BigInt(amountMicro) <= left && left > 0n;
      if (ok) s.open[id] = { amount: amountMicro, until };
      await this.storage.put(KEY, s);
      return ok ? { ok } : { ok, leftMicro: (left > 0n ? left : 0n).toString() };
    });
  }

  /** The request ended: count what it was billed (0 when it failed) on the day it was accepted, and free the rest. */
  settle(id: string, billedMicro: string, acceptedAt: number): Promise<void> {
    return this.lock.run(async () => {
      const s = await this.storage.get<Stored>(KEY);
      if (!s) return;
      delete s.open[id];
      if (Math.floor(acceptedAt / DAY_MS) === s.day) s.spent = (BigInt(s.spent) + BigInt(billedMicro)).toString();
      await this.storage.put(KEY, s);
    });
  }
}
