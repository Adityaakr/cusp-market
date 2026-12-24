/**
 * From per-request outcomes to the score's inputs (docs/spec.md section 9).
 *
 * - The window is the last 14 UTC days, ending at the scored epoch. A day of age a counts with weight 2^(-a/7), so
 *   rates use fractional, weighted counts.
 * - Organic traffic: buyers with under 0.10 USDC (100,000 micro) spent with this endpoint in the window are dropped
 *   (dust), and no buyer counts for more than 10% of the weighted organic attempts: a larger buyer's attempts and
 *   successes are scaled down to that cap.
 * - Latency (p90 TTFT on canaries) and throughput (p50 decode tokens per second, all traffic) are percentiles over
 *   the window's samples, unweighted (nearest rank). The model's reference value is the median across every
 *   provider of that manifest with samples.
 * - Goodput: a request is good when it answered, met the SLO (TTFT at most SLO_TTFT_MS and, when measured, decode
 *   speed at least SLO_TPS) and passed quality (a canary passed every check; an organic request was not
 *   over-billed on recount). Goodput per USD = weighted good requests / weighted USD spent, over canaries and the
 *   capped, dust-filtered organic traffic. The model's reference is the median across its providers.
 */
import { computeScore, toBps, type Gate, type ScoreComponents, type ScoreInputs } from "./score";

export const WINDOW_DAYS = 14;
export const HALF_LIFE_DAYS = 7;
export const BUYER_CAP_SHARE = 0.1;
export const DUST_MICRO = 100_000n;
export const SLO_TTFT_MS = 3000;
export const SLO_TPS = 10;

/** Answered, inside the SLO, and quality passed. Missing timings do not fail the SLO. */
export function isGood(o: Outcome): boolean {
  if (!o.ok) return false;
  if (o.ttftMs !== null && o.ttftMs > SLO_TTFT_MS) return false;
  if (o.tps !== null && o.tps < SLO_TPS) return false;
  if (o.kind === "canary") return o.canaryPass === true;
  return o.usageOk !== false;
}

export const decayWeight = (ageDays: number) => Math.pow(2, -ageDays / HALF_LIFE_DAYS);

/** One request's outcome, as the verifier records it for scoring. */
export interface Outcome {
  /** UTC day number (leaves.ts dayEpoch). */
  epoch: number;
  provider: string;
  manifestRoot: string;
  kind: "organic" | "canary";
  /** Organic: the buyer account (opaque id). Canaries: null. */
  buyer: string | null;
  /** Micro-USDC billed for the request. */
  spentMicro: bigint;
  /** A response arrived (not a 5xx, a timeout, or a 429 below declared capacity). */
  ok: boolean;
  /** Canaries only: receipt valid, manifest matches, output inside the reference band, tool calls valid. */
  canaryPass?: boolean;
  /** Recount result for a request with a receipt: true when not over-reported; null when not recounted. */
  usageOk: boolean | null;
  ttftMs: number | null;
  tps: number | null;
}

export const endpointKey = (provider: string, manifestRoot: string) => `${provider}:${manifestRoot}`;

export function percentile(xs: number[], q: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(q * s.length) - 1)];
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface WindowCounts {
  organic: { ok: number; n: number };
  canary: { ok: number; pass: number; n: number };
  usage: { ok: number; n: number };
  p90TtftMs: number | null;
  p50Tps: number | null;
  /** Weighted good requests per USD spent; null when nothing was spent. */
  goodputPerUsd: number | null;
  /** Weighted count of requests with a recount (the leaf's n, rounded). */
  nEffective: number;
}

/** Weighted counts for one endpoint's outcomes over the window ending at `epoch`. */
export function windowCounts(outcomes: Outcome[], epoch: number): WindowCounts {
  const inWindow = outcomes.filter((o) => o.epoch <= epoch && o.epoch > epoch - WINDOW_DAYS);
  const buyers = new Map<string, { ok: number; n: number; spent: bigint; good: number; usd: number }>();
  const canary = { ok: 0, pass: 0, n: 0 };
  let good = 0;
  let usd = 0;
  const usage = { ok: 0, n: 0 };
  const ttft: number[] = [];
  const tps: number[] = [];
  for (const o of inWindow) {
    const w = decayWeight(epoch - o.epoch);
    if (o.kind === "canary") {
      canary.n += w;
      if (o.ok) canary.ok += w;
      if (o.ok && o.canaryPass) canary.pass += w;
      if (o.ttftMs !== null) ttft.push(o.ttftMs);
      if (isGood(o)) good += w;
      usd += (w * Number(o.spentMicro)) / 1e6;
    } else {
      const b = buyers.get(o.buyer ?? "") ?? { ok: 0, n: 0, spent: 0n, good: 0, usd: 0 };
      b.n += w;
      if (o.ok) b.ok += w;
      if (isGood(o)) b.good += w;
      b.usd += (w * Number(o.spentMicro)) / 1e6;
      b.spent += o.spentMicro;
      buyers.set(o.buyer ?? "", b);
    }
    if (o.usageOk !== null) {
      usage.n += w;
      if (o.usageOk) usage.ok += w;
    }
    if (o.tps !== null) tps.push(o.tps);
  }
  const counted = [...buyers.values()].filter((b) => b.spent >= DUST_MICRO);
  const total = counted.reduce((a, b) => a + b.n, 0);
  const cap = BUYER_CAP_SHARE * total;
  const organic = { ok: 0, n: 0 };
  for (const b of counted) {
    const scale = b.n > cap ? cap / b.n : 1;
    organic.n += b.n * scale;
    organic.ok += b.ok * scale;
    good += b.good * scale;
    usd += b.usd * scale;
  }
  return { organic, canary, usage, p90TtftMs: percentile(ttft, 0.9), p50Tps: percentile(tps, 0.5), goodputPerUsd: usd > 0 ? good / usd : null, nEffective: Math.round(usage.n) };
}

export interface EndpointScore extends ScoreComponents {
  provider: string;
  manifestRoot: string;
  epoch: number;
  counts: WindowCounts;
  inputs: ScoreInputs;
}

/**
 * Score every endpoint that has outcomes in the window. `gateOf` gives each endpoint's gate (fault in the last 30
 * days, probation, or ok); see probation.ts.
 */
export function scoreEpoch(outcomes: Outcome[], epoch: number, gateOf: (provider: string, manifestRoot: string) => Gate): EndpointScore[] {
  const byEndpoint = new Map<string, Outcome[]>();
  for (const o of outcomes) {
    if (o.epoch > epoch || o.epoch <= epoch - WINDOW_DAYS) continue;
    const k = endpointKey(o.provider, o.manifestRoot);
    const list = byEndpoint.get(k) ?? [];
    list.push(o);
    byEndpoint.set(k, list);
  }
  const counts = new Map<string, WindowCounts>();
  for (const [k, list] of byEndpoint) counts.set(k, windowCounts(list, epoch));
  const byModel = new Map<string, { ttft: number[]; gpd: number[] }>();
  for (const [k, c] of counts) {
    const m = k.slice(k.indexOf(":") + 1);
    const agg = byModel.get(m) ?? { ttft: [], gpd: [] };
    if (c.p90TtftMs !== null) agg.ttft.push(c.p90TtftMs);
    if (c.goodputPerUsd !== null) agg.gpd.push(c.goodputPerUsd);
    byModel.set(m, agg);
  }
  const out: EndpointScore[] = [];
  for (const [k, c] of counts) {
    const [provider, manifestRoot] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
    const model = byModel.get(manifestRoot)!;
    const inputs: ScoreInputs = {
      organic: c.organic,
      canary: c.canary,
      usage: c.usage,
      p90TtftMs: c.p90TtftMs,
      modelMedianP90TtftMs: median(model.ttft),
      goodputPerUsd: c.goodputPerUsd,
      modelMedianGoodputPerUsd: median(model.gpd),
      gate: gateOf(provider, manifestRoot),
    };
    out.push({ ...computeScore(inputs), provider, manifestRoot, epoch, counts: c, inputs });
  }
  return out.sort((a, b) => (a.provider + a.manifestRoot < b.provider + b.manifestRoot ? -1 : 1));
}

/** The on-chain leaf of an endpoint's score. */
export function leafOf(s: EndpointScore) {
  return { provider: s.provider, manifestRoot: s.manifestRoot, epoch: s.epoch, scoreBps: s.scoreBps, rBps: toBps(s.r), vBps: toBps(s.v), lBps: toBps(s.L), tBps: toBps(s.T), n: s.counts.nEffective };
}
