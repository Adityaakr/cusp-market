/**
 * Small request-safety helpers, free of I/O: generation deadlines from a model's measured prefill and decode rates,
 * one request in flight per payment channel, and request-nonce replay. The forward market's miss and claim rules
 * are gone; the gateway itself is `api/`.
 */

/** Prefill and decode rates for a model build, tokens per second. */
export interface ModelRates {
  prefillTps: number;
  decodeTps: number;
}

/** Upper bound on any one non-streamed generation. */
export const MAX_GENERATION_MS = 600_000;

/**
 * How long a provider gets for a request: a base, the prompt at the prefill rate, and `max_tokens` at the decode rate
 * with 25% slack, capped at `MAX_GENERATION_MS`.
 */
export function generationTimeoutMs(promptTokens: number, maxTokens: number, m: ModelRates, baseMs = 10_000): number {
  const ms = baseMs + Math.ceil((promptTokens / m.prefillTps) * 1000) + Math.ceil((maxTokens / m.decodeTps) * 1000 * 1.25);
  return Math.min(ms, MAX_GENERATION_MS);
}

/**
 * One request in flight per channel. In session mode the voucher for request N is signed only after N−1's receipt
 * is checked, so a second concurrent request would be served on credit the buyer never signed for.
 */
export class InflightLocks {
  private readonly held = new Set<string>();
  tryAcquire(channel: string): boolean {
    if (this.held.has(channel)) return false;
    this.held.add(channel);
    return true;
  }
  release(channel: string): void {
    this.held.delete(channel);
  }
  busy(channel: string): boolean {
    return this.held.has(channel);
  }
}

/** Request nonces seen within the signature freshness window; a repeat is a replay. */
export class NonceCache {
  private readonly seen = new Map<string, number>();
  constructor(readonly ttlMs: number) {}
  /** True the first time a signer uses a nonce inside the window. */
  claim(signer: string, nonce: string, now = Date.now()): boolean {
    if (this.seen.size > 10_000) this.prune(now);
    const k = `${signer}:${nonce}`;
    const exp = this.seen.get(k);
    if (exp !== undefined && exp > now) return false;
    this.seen.set(k, now + this.ttlMs);
    return true;
  }
  prune(now = Date.now()): void {
    for (const [k, exp] of this.seen) if (exp <= now) this.seen.delete(k);
  }
}
