/**
 * Score v1 (docs/spec.md section 9): one number per (provider, model manifest) and UTC day, built only from gateway
 * measurements and verification outcomes.
 *
 *   LB(s, n) = one-sided 95% Wilson lower bound (z = 1.645) on (s + 8, n + 10)
 *   R = min(LB(organic_ok, organic_n), LB(canary_ok, canary_n))
 *   V = min(LB(canary_pass, canary_n), LB(usage_ok, all_n))
 *   L = min(1, median_p90_ttft(model) / p90_ttft(provider))
 *   T = min(1, goodput_per_usd(provider) / median_goodput_per_usd(model))   (goodput: answered, met the SLO and
 *       passed quality, per dollar spent; window.ts. Score v1 used decode throughput here; goodput replaced it.)
 *   r = clamp((R - 0.80) / 0.19, 0, 1);  v = clamp((V - 0.90) / 0.09, 0, 1)
 *   G = 0 after an upheld fault in 30 days; 0.5 on probation; 1 otherwise
 *   score_bps = round(10000 * G * max(r,.01)^0.4 * max(v,.01)^0.4 * max(L,.01)^0.1 * max(T,.01)^0.1)
 *
 * Counts may be fractional: the window weights each day by 2^(-age/7) (window.ts). Every operation here is an IEEE
 * double operation that Rust's f64 performs identically except `pow`, so the shared vectors
 * (test/score-vectors.json) carry the component values as well as the result.
 */

export const WILSON_Z = 1.645;
export const PRIOR_SUCCESSES = 8;
export const PRIOR_TRIALS = 10;

export const R_FLOOR = 0.8;
export const R_SPAN = 0.19;
export const V_FLOOR = 0.9;
export const V_SPAN = 0.09;

/** One-sided Wilson lower bound on s successes in n trials, after adding the pessimistic prior (8 in 10). */
export function wilsonLower(successes: number, trials: number, z = WILSON_Z): number {
  if (!(trials >= 0) || !(successes >= 0) || successes > trials) throw new Error(`wilsonLower: need 0 <= s <= n, got s=${successes} n=${trials}`);
  const s = successes + PRIOR_SUCCESSES;
  const n = trials + PRIOR_TRIALS;
  const p = s / n;
  const z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
}

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export type Gate = "ok" | "probation" | "fault";
export const GATE_VALUE: Record<Gate, number> = { ok: 1, probation: 0.5, fault: 0 };

export interface Rate {
  ok: number;
  n: number;
}

export interface ScoreInputs {
  /** Organic traffic after the per-buyer cap and the dust filter: requests that succeeded, of those attempted. */
  organic: Rate;
  /** Canaries: `ok` succeeded (a response arrived), `pass` also passed every check, of `n` sent. */
  canary: { ok: number; pass: number; n: number };
  /** Every request with a receipt: `ok` had no usage over-report on recount. */
  usage: Rate;
  /** Provider p90 time to first token on the fixed canary workloads, and the median of that across the model's providers. */
  p90TtftMs: number | null;
  modelMedianP90TtftMs: number | null;
  /** Good requests (answered, inside the SLO, quality passed) per USD spent, and the median across the model's providers. */
  goodputPerUsd: number | null;
  modelMedianGoodputPerUsd: number | null;
  gate: Gate;
}

export interface ScoreComponents {
  R: number;
  V: number;
  L: number;
  T: number;
  r: number;
  v: number;
  G: number;
  scoreBps: number;
}

/**
 * Latency and goodput ratios. With no measurement on either side the ratio is 1: a provider with no traffic is
 * already held near zero by r and v, and speed cannot buy back verification in a geometric mean.
 */
export function latencyRatio(p90TtftMs: number | null, modelMedianP90TtftMs: number | null): number {
  if (p90TtftMs === null || modelMedianP90TtftMs === null || !(p90TtftMs > 0)) return 1;
  return Math.min(1, modelMedianP90TtftMs / p90TtftMs);
}

export function goodputRatio(goodputPerUsd: number | null, modelMedianGoodputPerUsd: number | null): number {
  if (goodputPerUsd === null || modelMedianGoodputPerUsd === null || !(modelMedianGoodputPerUsd > 0)) return 1;
  return Math.min(1, goodputPerUsd / modelMedianGoodputPerUsd);
}

/** The score from the band values; exposed so the vectors can pin each step. */
export function scoreFromComponents(R: number, V: number, L: number, T: number, G: number): ScoreComponents {
  const r = clamp01((R - R_FLOOR) / R_SPAN);
  const v = clamp01((V - V_FLOOR) / V_SPAN);
  const f = (x: number, e: number) => Math.pow(Math.max(x, 0.01), e);
  const scoreBps = Math.round(10000 * G * f(r, 0.4) * f(v, 0.4) * f(L, 0.1) * f(T, 0.1));
  return { R, V, L, T, r, v, G, scoreBps };
}

export function computeScore(i: ScoreInputs): ScoreComponents {
  const allN = i.usage.n;
  const R = Math.min(wilsonLower(i.organic.ok, i.organic.n), wilsonLower(i.canary.ok, i.canary.n));
  const V = Math.min(wilsonLower(i.canary.pass, i.canary.n), wilsonLower(i.usage.ok, allN));
  const L = latencyRatio(i.p90TtftMs, i.modelMedianP90TtftMs);
  const T = goodputRatio(i.goodputPerUsd, i.modelMedianGoodputPerUsd);
  return scoreFromComponents(R, V, L, T, GATE_VALUE[i.gate]);
}

/** A component in basis points, as the on-chain leaf stores it (u16). */
export const toBps = (x: number) => Math.round(clamp01(x) * 10000);
