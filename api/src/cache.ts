/**
 * What an isolate keeps of the database, so a request does not wait for a read it made a moment ago. The database is
 * in one region and a request may arrive on another continent, where each read costs 100 ms or more.
 *
 * An entry is never used past `ttlMs` from the moment its read began. From `refreshMs` on, a request that uses it also
 * starts a new read behind its answer, so under steady traffic nobody waits for an expiry.
 */

/** Keeps a promise running after the answer is sent (`ExecutionContext.waitUntil`). */
export type Later = (p: Promise<unknown>) => void;

/** A refresh that has not finished by now is taken for lost, and the next request starts another. */
const REFRESH_LOST_MS = 5_000;

export class RefreshingCache<V> {
  private readonly m = new Map<string, { v: V; at: number }>();
  private readonly refreshing = new Map<string, number>();
  private generation = 0;

  constructor(
    private readonly o: { ttlMs: number; refreshMs: number; max?: number },
    private readonly now: () => number = Date.now,
  ) {}

  /** The entry, or a new read when there is none young enough. Without `later` nothing is refreshed ahead. */
  async get(k: string, read: () => Promise<V>, later?: Later): Promise<V> {
    const e = this.m.get(k);
    const now = this.now();
    const age = e ? now - e.at : Infinity;
    if (!e || age >= this.o.ttlMs) return this.read(k, read);
    if (later && age >= this.o.refreshMs && (this.refreshing.get(k) ?? 0) <= now) {
      this.refreshing.set(k, now + REFRESH_LOST_MS);
      // One that fails leaves the entry to its own end; the request that reads it then sees the error.
      later(this.read(k, read).catch((err: unknown) => console.error("cache refresh", String(err))).finally(() => this.refreshing.delete(k)));
    }
    return e.v;
  }

  /** Read now, whatever is kept, and keep the result. */
  async read(k: string, read: () => Promise<V>): Promise<V> {
    const at = this.now();
    const generation = this.generation;
    const v = await read();
    // Cleared while this was being read: it may be what the change replaced. A read that began later stays, too.
    if (generation === this.generation && (this.m.get(k)?.at ?? 0) <= at) {
      this.m.delete(k);
      if (this.m.size >= (this.o.max ?? 1_000)) this.m.delete(this.m.keys().next().value!);
      this.m.set(k, { v, at });
    }
    return v;
  }

  /** Forget everything, reads under way included: what they return is not kept. */
  clear(): void {
    this.generation++;
    this.m.clear();
    this.refreshing.clear();
  }
}
