/** Statistics used by the reports. Percentiles are nearest rank, as in the score (`verifier/src/score/window.ts`). */

export function percentile(xs: number[], q: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
}

export const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
export const mean = (xs: number[]): number | null => (xs.length ? sum(xs) / xs.length : null);

export interface Summary {
  n: number;
  mean: number | null;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export function summarize(xs: number[]): Summary {
  return { n: xs.length, mean: mean(xs), p50: percentile(xs, 0.5), p95: percentile(xs, 0.95), max: percentile(xs, 1) };
}

/** Deterministic random numbers in [0, 1) (mulberry32), so a trace or a bootstrap repeats exactly from its seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Two-sided exact McNemar test: `b` pairs changed one way and `c` the other. */
export function mcnemar(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let logTerm = -n * Math.LN2;
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    tail += Math.exp(logTerm);
    logTerm += Math.log((n - i) / (i + 1));
  }
  return Math.min(1, 2 * tail);
}

export interface Interval {
  lo: number;
  hi: number;
}

/**
 * 95% percentile-bootstrap interval of `stat` over resampled indices 0..n-1. Resampling the request index keeps pairs
 * together when both runs replay the same trace. Resamples where the statistic is undefined are skipped.
 */
export function bootstrap(n: number, stat: (idx: number[]) => number | null, seed = 1, rounds = 1000): Interval | null {
  if (n === 0) return null;
  const rand = rng(seed);
  const vals: number[] = [];
  for (let r = 0; r < rounds; r++) {
    const idx = Array.from({ length: n }, () => Math.floor(rand() * n));
    const v = stat(idx);
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length < rounds / 2) return null;
  return { lo: percentile(vals, 0.025)!, hi: percentile(vals, 0.975)! };
}
