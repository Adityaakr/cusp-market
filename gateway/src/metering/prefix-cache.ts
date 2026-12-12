/**
 * The gateway's own count of cacheable prompt-prefix tokens.
 *
 * Only the provider sees its KV-cache hits, and an under-reported hit overcharges the buyer by the input/cache price
 * ratio. So the gateway keeps, per scope (a channel or account, with the provider and the model), the chained hashes of
 * the prompt prefixes it has already sent, in fixed-size token blocks, within the provider's declared cache lifetime.
 * A new prompt's cacheable prefix is the run of leading blocks already seen. That is what prefix caching engines do
 * (vLLM, SGLang: block-hashed prefixes; hosted APIs: a minimum prefix length and a TTL), so the count is an upper
 * bound the provider can actually achieve when it routes the scope's requests to the same cache.
 *
 * The provider declares its parameters in its feed: block size, minimum cacheable prefix, TTL, and whether a hit
 * refreshes the TTL.
 */
import { createHash } from "node:crypto";

export interface CacheParams {
  /** Tokens per hashed block (vLLM's default is 16). */
  blockTokens: number;
  /** Below this many prefix tokens nothing counts as cached (hosted APIs use 1,024). */
  minCachedTokens: number;
  /** How long a prefix stays cached after it was last sent, in ms. */
  ttlMs: number;
  /** Whether a hit refreshes the TTL (true for engines with LRU eviction and for hosted APIs). */
  refreshOnHit: boolean;
  /** Blocks remembered per scope before the oldest are evicted. */
  maxBlocksPerScope: number;
}

export const DEFAULT_CACHE_PARAMS: CacheParams = { blockTokens: 16, minCachedTokens: 0, ttlMs: 5 * 60_000, refreshOnHit: true, maxBlocksPerScope: 1 << 16 };

/** Chained block hashes: h_i = sha256(h_{i-1} || ids of block i as u32 LE). Only full blocks are hashed. */
export function blockHashes(ids: number[], blockTokens: number): string[] {
  const out: string[] = [];
  let prev = Buffer.alloc(32);
  for (let start = 0; start + blockTokens <= ids.length; start += blockTokens) {
    const block = Buffer.alloc(blockTokens * 4);
    for (let i = 0; i < blockTokens; i++) block.writeUInt32LE(ids[start + i], i * 4);
    prev = createHash("sha256").update(prev).update(block).digest();
    out.push(prev.toString("hex"));
  }
  return out;
}

export class PrefixCache {
  private readonly scopes = new Map<string, Map<string, number>>();

  constructor(
    private readonly params: CacheParams = DEFAULT_CACHE_PARAMS,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(params.blockTokens) || params.blockTokens < 1) throw new Error("blockTokens must be a positive integer");
  }

  /**
   * Count the cacheable prefix of `ids` in `scope`, then record the prompt as sent. The last prompt token is never
   * counted as cached: an engine must compute at least one token to produce output.
   */
  observe(scope: string, ids: number[]): number {
    const { blockTokens, minCachedTokens, ttlMs, refreshOnHit, maxBlocksPerScope } = this.params;
    const t = this.now();
    let seen = this.scopes.get(scope);
    if (!seen) this.scopes.set(scope, (seen = new Map()));
    const hashes = blockHashes(ids, blockTokens);
    let hit = 0;
    while (hit < hashes.length) {
      const at = seen.get(hashes[hit]);
      if (at === undefined || t - at > ttlMs) break;
      hit++;
    }
    let cached = hit * blockTokens;
    // A prompt that is entirely cached still recomputes its last block (the one holding its last token).
    if (cached >= ids.length) cached = Math.floor((ids.length - 1) / blockTokens) * blockTokens;
    if (cached < minCachedTokens) cached = 0;

    hashes.forEach((h, i) => {
      if (i < hit && !refreshOnHit) return;
      seen.delete(h); // re-insert so Map order is recency order
      seen.set(h, t);
    });
    while (seen.size > maxBlocksPerScope) seen.delete(seen.keys().next().value as string);
    return cached;
  }

  /** Drop expired blocks everywhere (call on a timer). */
  sweep(): void {
    const t = this.now();
    for (const [scope, seen] of this.scopes) {
      for (const [h, at] of seen) if (t - at > this.params.ttlMs) seen.delete(h);
      if (seen.size === 0) this.scopes.delete(scope);
    }
  }

  blocks(scope: string): number {
    return this.scopes.get(scope)?.size ?? 0;
  }
}
