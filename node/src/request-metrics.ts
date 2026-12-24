/**
 * Per-request serving metrics (inference-efficiency spec A and C): time to first token, inter-token gaps, decode speed
 * and prefix-cache hits, from the node's own clock on the stream it relays and the engine's usage numbers.
 *
 * - TTFT is from the request frame reaching the node to the first chunk with visible output.
 * - A gap is the time between two consecutive output chunks. Engines batch several tokens per chunk under load, so
 *   gaps are per chunk, which is what a streaming client feels.
 * - Decode speed is completion tokens over the time after the first token.
 * - Cached tokens are the engine's prefix-cache hits (`usage.prompt_tokens_details.cached_tokens`); prefill tokens
 *   are the rest of the prompt.
 *
 * TTFT and cached tokens are also in the signed receipt (`ttftMs`, `cachedTokens`); the rest goes on the `done`
 * frame as `metrics` and into the local status and `cusp-node status`.
 */
export interface RequestMetrics {
  ttftMs: number;
  latencyMs: number;
  gapMeanMs: number | null;
  gapP95Ms: number | null;
  gapMaxMs: number | null;
  decodeTps: number | null;
  promptTokens: number;
  cachedTokens: number;
  prefillTokens: number;
  completionTokens: number;
}

export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
}

const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

/** `outputAt`: ms since the request started at which each output-carrying chunk arrived. */
export function requestMetrics(outputAt: number[], latencyMs: number, usage: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null } | null): RequestMetrics {
  const gaps: number[] = [];
  for (let i = 1; i < outputAt.length; i++) gaps.push(outputAt[i]! - outputAt[i - 1]!);
  const ttft = outputAt[0] ?? latencyMs;
  const prompt = usage?.prompt_tokens ?? 0;
  const completion = usage?.completion_tokens ?? 0;
  const cached = Math.min(prompt, usage?.prompt_tokens_details?.cached_tokens ?? 0);
  const decodeMs = outputAt.length > 1 ? outputAt.at(-1)! - ttft : 0;
  return {
    ttftMs: r1(ttft)!,
    latencyMs: r1(latencyMs)!,
    gapMeanMs: gaps.length ? r1(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
    gapP95Ms: r1(percentile(gaps, 0.95)),
    gapMaxMs: gaps.length ? r1(Math.max(...gaps)) : null,
    decodeTps: decodeMs > 0 && completion > 1 ? r1(((completion - 1) * 1000) / decodeMs) : null,
    promptTokens: prompt,
    cachedTokens: cached,
    prefillTokens: prompt - cached,
    completionTokens: completion,
  };
}

/** The service level a request must meet to count towards goodput. */
export interface Slo {
  ttftMs: number;
  gapP95Ms: number;
}
export const DEFAULT_SLO: Slo = { ttftMs: 2000, gapP95Ms: 150 };

export function meetsSlo(m: RequestMetrics, slo: Slo = DEFAULT_SLO): boolean {
  return m.ttftMs <= slo.ttftMs && (m.gapP95Ms === null || m.gapP95Ms <= slo.gapP95Ms);
}

export interface WindowSummary {
  n: number;
  failed: number;
  ttftP50Ms: number | null;
  ttftP95Ms: number | null;
  gapP95Ms: number | null;
  decodeTpsP50: number | null;
  cacheHitRatio: number | null;
  /** Share of all requests (failed included) that succeeded within the SLO. */
  goodput: number | null;
  slo: Slo;
}

/** The last `size` requests, for status and routing hints. */
export class MetricsWindow {
  private items: { ok: boolean; m: RequestMetrics | null }[] = [];
  private readonly size: number;
  readonly slo: Slo;
  constructor(size = 500, slo: Slo = DEFAULT_SLO) {
    this.size = size;
    this.slo = slo;
  }

  add(ok: boolean, m: RequestMetrics | null): void {
    this.items.push({ ok, m });
    if (this.items.length > this.size) this.items.shift();
  }

  summary(): WindowSummary {
    const ok = this.items.filter((i) => i.ok && i.m).map((i) => i.m!);
    const prompt = ok.reduce((a, m) => a + m.promptTokens, 0);
    const cached = ok.reduce((a, m) => a + m.cachedTokens, 0);
    return {
      n: this.items.length,
      failed: this.items.filter((i) => !i.ok).length,
      ttftP50Ms: r1(percentile(ok.map((m) => m.ttftMs), 0.5)),
      ttftP95Ms: r1(percentile(ok.map((m) => m.ttftMs), 0.95)),
      gapP95Ms: r1(percentile(ok.map((m) => m.gapP95Ms).filter((x): x is number => x !== null), 0.95)),
      decodeTpsP50: r1(percentile(ok.map((m) => m.decodeTps).filter((x): x is number => x !== null), 0.5)),
      cacheHitRatio: prompt ? Math.round((cached / prompt) * 1000) / 1000 : null,
      goodput: this.items.length ? Math.round((ok.filter((m) => meetsSlo(m, this.slo)).length / this.items.length) * 1000) / 1000 : null,
      slo: this.slo,
    };
  }
}
