/**
 * The storage the payment state machines run on. In production it is a Durable Object's `ctx.storage` (one
 * `ChannelSession` per account or channel, one `ProviderLedger` per provider). In tests it is `MemoryStorage`.
 * The interface is the subset of the Durable Object storage API the engine uses, so a DO passes `ctx.storage`
 * straight in.
 *
 * Values are stored as JSON-safe objects: money as decimal strings, never `bigint`, so any backend that can hold
 * JSON can hold the state.
 */

export interface PaymentStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  /** Write several keys as one: after a crash either all of them are there or none. */
  putAll(entries: Record<string, unknown>): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
}

/** In-memory storage that copies values through JSON, so a `bigint` stored by mistake fails in tests as it would in D1. */
export class MemoryStorage implements PaymentStorage {
  private readonly data = new Map<string, string>();

  async get<T>(key: string): Promise<T | undefined> {
    const v = this.data.get(key);
    return v === undefined ? undefined : (JSON.parse(v) as T);
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.data.set(key, JSON.stringify(value));
  }

  async putAll(entries: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)] as const)) this.data.set(k, v);
  }

  async delete(key: string): Promise<boolean> {
    return this.data.delete(key);
  }

  async list<T>(options: { prefix: string }): Promise<Map<string, T>> {
    const out = new Map<string, T>();
    for (const k of [...this.data.keys()].sort()) if (k.startsWith(options.prefix)) out.set(k, JSON.parse(this.data.get(k) as string) as T);
    return out;
  }

  /** Every stored key and value, for assertions. */
  dump(): Record<string, unknown> {
    return Object.fromEntries([...this.data.entries()].map(([k, v]) => [k, JSON.parse(v)]));
  }
}

/** A key prefix over another storage, so several state machines can share one backend in tests. */
export function prefixed(inner: PaymentStorage, prefix: string): PaymentStorage {
  return {
    get: (k) => inner.get(prefix + k),
    put: (k, v) => inner.put(prefix + k, v),
    putAll: (e) => inner.putAll(Object.fromEntries(Object.entries(e).map(([k, v]) => [prefix + k, v]))),
    delete: (k) => inner.delete(prefix + k),
    async list<T>(o: { prefix: string }) {
      const m = await inner.list<T>({ prefix: prefix + o.prefix });
      return new Map([...m.entries()].map(([k, v]) => [k.slice(prefix.length), v]));
    },
  };
}

/**
 * One operation at a time. A Durable Object already delivers events one at a time while a storage call is pending,
 * but not across an `await` on anything else; the state machines also run outside a DO (tests, the localnet run),
 * so every read-modify-write goes through this lock.
 */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

/**
 * Single-use nonces kept in `storage` under `prefix`: false when `key` was seen within `ttlMs`. Entries older than
 * the window are swept as new ones arrive. Call inside the owner's lock.
 */
export async function useNonceIn(storage: PaymentStorage, prefix: string, key: string, nowMs: number, ttlMs: number): Promise<boolean> {
  const k = prefix + key;
  const seen = await storage.get<number>(k);
  if (seen !== undefined && nowMs - seen < ttlMs) return false;
  for (const [old, at] of await storage.list<number>({ prefix })) if (nowMs - at >= ttlMs) await storage.delete(old);
  await storage.put(k, nowMs);
  return true;
}
