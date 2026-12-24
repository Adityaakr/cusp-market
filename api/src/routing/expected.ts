/**
 * Expected completion time for a request on an endpoint (docs/spec.md section 10, "Routing"; inference-efficiency
 * spec B): route by expected wait plus remaining work, not by cache alone.
 *
 *   total = queue + prefill(uncached prompt tokens) + decode(output tokens x per-token gap under load)
 *
 * The per-endpoint numbers come from the gateway's own measurements (ProviderConnection keeps a moving average of
 * prefill tokens per second and of the per-token decode gap normalised to an idle node). Endpoints without
 * measurements get conservative defaults from their medians, so a new node is neither starved nor flooded.
 */

export interface PerfInputs {
  capacity: number;
  inflight: number;
  /** Requests the node reports waiting in its own queue. */
  queued: number;
  /** Prefill throughput, prompt tokens per second (moving average). */
  prefillTps: number | null;
  /** Per-token decode gap on an idle node, ms (moving average). */
  decodeGapMs: number | null;
  ttftP50Ms: number | null;
  tpsP50: number | null;
}

export interface Job {
  promptTokens: number;
  /** Prompt tokens this endpoint is expected to hold in its prefix cache. */
  cachedTokens: number;
  maxTokens: number;
}

export interface Estimate {
  queueMs: number;
  prefillMs: number;
  decodeMs: number;
  /** queue + prefill: the expected time to first token. */
  ttftMs: number;
  totalMs: number;
}

/** Network and scheduling overhead on every request. */
export const BASE_MS = 120;
/** How much a full batch slows each stream's decode, relative to an idle node (continuous batching). */
export const LOAD_SLOWDOWN = 0.6;
/** Output tokens assumed when max_tokens is larger: most answers stop well before a large cap. */
export const DECODE_TOKEN_CAP = 1024;
const DEFAULT_PREFILL_TPS = 1500;
const DEFAULT_GAP_MS = 40;

export function prefillTpsOf(p: PerfInputs): number {
  if (p.prefillTps && p.prefillTps > 0) return p.prefillTps;
  if (p.tpsP50 && p.tpsP50 > 0) return p.tpsP50 * 20;
  return DEFAULT_PREFILL_TPS;
}

export function gapOf(p: PerfInputs): number {
  if (p.decodeGapMs && p.decodeGapMs > 0) return p.decodeGapMs;
  if (p.tpsP50 && p.tpsP50 > 0) return 1000 / p.tpsP50;
  return DEFAULT_GAP_MS;
}

export function estimate(p: PerfInputs, job: Job): Estimate {
  const cap = Math.max(1, p.capacity);
  const util = Math.min(1, p.inflight / cap);
  const uncached = Math.max(0, job.promptTokens - Math.min(job.cachedTokens, job.promptTokens));
  const prefillMs = BASE_MS + (uncached / prefillTpsOf(p)) * 1000;
  const gap = gapOf(p) * (1 + LOAD_SLOWDOWN * util);
  const decodeMs = Math.min(job.maxTokens, DECODE_TOKEN_CAP) * gap;
  // A queued request waits for a slot: roughly one request's service time per batch slot ahead of it.
  const ahead = Math.max(0, p.queued + p.inflight - cap + 1);
  const queueMs = p.inflight >= cap || p.queued > 0 ? (ahead * (prefillMs + decodeMs)) / cap : 0;
  return { queueMs, prefillMs, decodeMs, ttftMs: queueMs + prefillMs, totalMs: queueMs + prefillMs + decodeMs };
}
