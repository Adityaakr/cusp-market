/**
 * The reference band for black-box canaries (the `audited` tier, docs/spec.md section 6), from the E2 study
 * (docs/measurements.md, "E2 widened").
 *
 * A canary is a temperature-0 request. The verifier sends the same request to CUSP's reference deployment of the
 * model's pinned weights, tokenizes both outputs with the pinned tokenizer, and measures how much of the reference
 * the candidate reproduces before the first divergence. Logprobs are not needed: the gateway forwards only the hashed
 * request fields, and token ids of the visible text carry the signal E2 measured.
 *
 * A canary is inside the band when the shared prefix is at least `minPrefixShare` of the reference (E2: 0.5). An
 * endpoint fails when its pass count over the window is implausibly low for an honest host: a one-sided binomial
 * test against the honest per-canary pass rate `honestPass` (calibrated per engine and hardware class; E2 measured
 * 0.83 for the same weights on a different backend and 1.0 on the same one), at significance `alpha`.
 */
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import { generatedText } from "../recount/recount";

export interface BandPolicy {
  minPrefixShare: number;
  honestPass: number;
  alpha: number;
  /** Below this many canaries in the window there is no verdict. */
  minCanaries: number;
  /** Window for the audited tier, in days. */
  windowDays: number;
}

export const DEFAULT_BAND: BandPolicy = { minPrefixShare: 0.5, honestPass: 0.8, alpha: 1e-6, minCanaries: 20, windowDays: 7 };

export interface Output {
  content: string | null;
  reasoning: string | null;
  tool_calls?: unknown[] | null;
  finish_reason: string | null;
}

export interface Comparison {
  refTokens: number;
  candTokens: number;
  matched: number;
  prefixShare: number;
  exact: boolean;
}

export function compareOutputs(tok: PinnedTokenizer, ref: Output, cand: Output): Comparison {
  const a = tok.encode(generatedText(tok, { content: ref.content, reasoning: ref.reasoning, tool_calls: null, finish_reason: ref.finish_reason }));
  const b = tok.encode(generatedText(tok, { content: cand.content, reasoning: cand.reasoning, tool_calls: null, finish_reason: cand.finish_reason }));
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { refTokens: a.length, candTokens: b.length, matched: i, prefixShare: a.length ? i / a.length : b.length === 0 ? 1 : 0, exact: i === a.length && a.length === b.length };
}

/** P(X <= x) for X ~ Binomial(n, p), summed in log space so large n stays accurate. */
export function binomCdf(x: number, n: number, p: number): number {
  if (x < 0) return 0;
  if (x >= n) return 1;
  if (p <= 0) return 1;
  if (p >= 1) return 0;
  const lp = Math.log(p);
  const lq = Math.log1p(-p);
  let logC = 0; // log C(n, 0)
  let sum = 0;
  for (let k = 0; k <= x; k++) {
    if (k > 0) logC += Math.log(n - k + 1) - Math.log(k);
    sum += Math.exp(logC + k * lp + (n - k) * lq);
  }
  return Math.min(1, sum);
}

export type BandVerdict = "insufficient" | "pass" | "suspect" | "fail";

export interface BandDecision {
  verdict: BandVerdict;
  n: number;
  passes: number;
  passShare: number | null;
  /** P(this few passes | an honest host): small means the endpoint is not behaving like the reference. */
  pHonest: number;
}

/** `suspect` (p < 0.01) raises the canary rate; `fail` (p < alpha) drops the audited tier and opens an incident. */
export function decideBand(passes: number, n: number, policy: BandPolicy = DEFAULT_BAND): BandDecision {
  const pHonest = binomCdf(Math.floor(passes), Math.floor(n), policy.honestPass);
  const passShare = n ? passes / n : null;
  if (pHonest < policy.alpha) return { verdict: "fail", n, passes, passShare, pHonest };
  if (n < policy.minCanaries) return { verdict: "insufficient", n, passes, passShare, pHonest };
  if (pHonest < 0.01) return { verdict: "suspect", n, passes, passShare, pHonest };
  return { verdict: "pass", n, passes, passShare, pHonest };
}
