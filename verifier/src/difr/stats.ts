/**
 * Token-DiFR decisions: per-request summaries of the reference's per-token margins, a calibrated honest band per
 * deployment class (manifest, quantization tier class, engine and minor version, GPU class), and a one-sided test per endpoint.
 *
 * A margin is how far the provider's token fell behind the reference's choice under the request's seed (verifier/difr
 * computes them). Margins are clipped so a single tokenization mismatch cannot dominate; a token the reference filtered
 * out counts as the clip. Honest deployments on another GPU of the same class give a small positive per-token mean
 * mu; quantization or another model gives a larger one.
 *
 * The test pools tokens across an endpoint's sampled requests: S = sum of clipped margins, N = tokens. Under the
 * honest band, S - mu N has variance tau^2 N, with tau^2 fitted per request (so correlation inside a request is
 * absorbed). z = (S - mu N) / sqrt(tau^2 N); the endpoint fails above zFail and is suspect above zSuspect.
 */

export interface DifrPolicy {
  /** Per-token margin cap, in logits. */
  clip: number;
  /** One-sided z for a failure (4.75 is p = 1e-6, as for canaries). */
  zFail: number;
  zSuspect: number;
  /** Sampled requests needed in the window before a decision. */
  minRequests: number;
  minTokens: number;
  windowDays: number;
  /** Lower bound on tau^2, so a perfectly reproducible calibration does not fail every rounding difference. */
  tau2Floor: number;
}

export const DEFAULT_DIFR_POLICY: DifrPolicy = { clip: 5, zFail: 4.75, zSuspect: 2.33, minRequests: 20, minTokens: 1000, windowDays: 7, tau2Floor: 1e-3 };

export interface MarginSummary {
  tokens: number;
  /** Sum of clipped margins. */
  sum: number;
  sumSq: number;
  exact: number;
  /** Tokens the reference filtered out or did not return (counted at the clip). */
  outside: number;
}

export function summarize(margins: (number | null)[], exact: boolean[], clip: number): MarginSummary {
  let sum = 0;
  let sumSq = 0;
  let outside = 0;
  for (const m of margins) {
    const c = m === null || !Number.isFinite(m) ? clip : Math.min(Math.max(m, 0), clip);
    if (m === null || !Number.isFinite(m)) outside++;
    sum += c;
    sumSq += c * c;
  }
  return { tokens: margins.length, sum, sumSq, exact: exact.filter(Boolean).length, outside };
}

/**
 * The quantization tier class a receipt's `quantization` falls in: the offer and the receipt name the tier, and each
 * class is calibrated on its own (16-bit, fp8, int8, 4-bit).
 */
export function quantClass(quantization: string | null): string {
  const q = (quantization ?? "").toLowerCase();
  if (!q || /bf16|fp16|f16|16/.test(q)) return "16bit";
  if (/fp8|f8|e4m3|e5m2/.test(q)) return "fp8";
  if (/int8|q8|w8a8|8bit/.test(q)) return "int8";
  if (/int4|q4|awq|gptq|4bit|nf4|w4a16|mxfp4/.test(q)) return "4bit";
  return q.replace(/[^a-z0-9]+/g, "-");
}

export function deploymentKey(manifestRoot: string, quantization: string | null, engine: string, engineVersion: string | null, gpuClass: string | null): string {
  const minor = (engineVersion ?? "unknown").split(".").slice(0, 2).join(".");
  return `${manifestRoot}|${quantClass(quantization)}|${engine}|${minor}|${gpuClass ?? "unknown"}`;
}

export interface Calibration {
  key: string;
  mu: number;
  tau2: number;
  requests: number;
  tokens: number;
  clip: number;
  /** The reference the margins were computed on (verifier/difr GET /health). */
  reference: Record<string, unknown>;
  at: number;
}

export function fitCalibration(key: string, rows: MarginSummary[], clip: number, reference: Record<string, unknown>, at = Date.now()): Calibration {
  const tokens = rows.reduce((a, r) => a + r.tokens, 0);
  if (!tokens) throw new Error("no tokens to calibrate on");
  const mu = rows.reduce((a, r) => a + r.sum, 0) / tokens;
  const tau2 = rows.reduce((a, r) => a + (r.sum - mu * r.tokens) ** 2, 0) / tokens;
  return { key, mu, tau2, requests: rows.length, tokens, clip, reference, at };
}

export interface DifrDecision {
  verdict: "pass" | "suspect" | "fail" | "insufficient" | "uncalibrated";
  requests: number;
  tokens: number;
  meanMargin: number | null;
  z: number | null;
  exactShare: number | null;
}

export function decideDifr(cal: Calibration | null, rows: MarginSummary[], policy: DifrPolicy = DEFAULT_DIFR_POLICY): DifrDecision {
  const tokens = rows.reduce((a, r) => a + r.tokens, 0);
  const sum = rows.reduce((a, r) => a + r.sum, 0);
  const base = { requests: rows.length, tokens, meanMargin: tokens ? sum / tokens : null, exactShare: tokens ? rows.reduce((a, r) => a + r.exact, 0) / tokens : null };
  if (!cal) return { verdict: "uncalibrated", z: null, ...base };
  if (!tokens) return { verdict: "insufficient", z: null, ...base };
  const z = (sum - cal.mu * tokens) / Math.sqrt(Math.max(cal.tau2, policy.tau2Floor) * tokens);
  // Overwhelming evidence fails before the minimum count, as with canaries.
  if (z > policy.zFail * 2) return { verdict: "fail", z, ...base };
  if (rows.length < policy.minRequests || tokens < policy.minTokens) return { verdict: "insufficient", z, ...base };
  return { verdict: z > policy.zFail ? "fail" : z > policy.zSuspect ? "suspect" : "pass", z, ...base };
}

/**
 * How often honest held-out traffic would fail: the held-out rows are cut into consecutive windows of
 * `policy.minRequests` requests and each window is decided against the calibration.
 */
export function holdoutFalseFail(cal: Calibration, holdout: MarginSummary[], policy: DifrPolicy = DEFAULT_DIFR_POLICY): { windows: number; failed: number; suspect: number; maxZ: number } {
  let failed = 0;
  let suspect = 0;
  let windows = 0;
  let maxZ = -Infinity;
  const p = { ...policy, minTokens: 0 };
  for (let i = 0; i + policy.minRequests <= holdout.length; i += policy.minRequests) {
    const d = decideDifr(cal, holdout.slice(i, i + policy.minRequests), p);
    windows++;
    if (d.verdict === "fail") failed++;
    if (d.verdict === "suspect") suspect++;
    maxZ = Math.max(maxZ, d.z ?? -Infinity);
  }
  return { windows, failed, suspect, maxZ };
}
