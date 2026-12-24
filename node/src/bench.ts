/**
 * `cusp-node bench`: measure the engine before advertising capacity (inference-efficiency spec A and C).
 *
 * Concurrency ramp: run 1, 2, 4, 8 … streams at once against the engine directly (not through the gateway), each
 * stream a fixed prompt with a fixed `max_tokens`. Per step, record total output tokens per second, TTFT p95, the
 * worst per-request p95 inter-chunk gap and errors. Stop at the first step that breaks the SLO or errors, or once
 * throughput grows by less than `minGain` (the GPU is saturated). Capacity is the last step inside the SLO.
 *
 * Speculative decoding: run the same prompts one at a time (where speculation helps) against the plain engine and a
 * speculative one, and compare final output tokens per second including the draft's time. Recommend it only when it
 * gains at least `minGain`.
 */
import { engineBody, streamChat } from "./engines/adapters";
import type { EngineKind, Fetch } from "./engines/types";
import { Assembler } from "./assemble";
import { DEFAULT_SLO, percentile, requestMetrics, type RequestMetrics, type Slo } from "./request-metrics";

export interface BenchTarget {
  url: string;
  kind: EngineKind;
  engineModel: string;
}

export interface StepResult {
  concurrency: number;
  requests: number;
  errors: number;
  wallMs: number;
  outputTokens: number;
  tokensPerSec: number;
  ttftP50Ms: number | null;
  ttftP95Ms: number | null;
  /** Worst per-request p95 gap in the step. */
  gapP95Ms: number | null;
  withinSlo: boolean;
  why: string | null;
}

export interface RampResult {
  steps: StepResult[];
  capacity: number;
  stoppedBecause: string;
  slo: Slo;
}

const PROMPT = (i: number) => `Request ${i}. Write a short paragraph about how rivers shape valleys, then list three rivers and the countries they cross.`;

async function one(t: BenchTarget, prompt: string, maxTokens: number, f?: Fetch, timeoutMs = 120_000): Promise<{ ok: boolean; m: RequestMetrics | null; error?: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
  const asm = new Assembler();
  const outputAt: number[] = [];
  const start = performance.now();
  try {
    const body = engineBody({ model: t.engineModel, messages: [{ role: "user", content: prompt }], max_tokens: maxTokens, temperature: 0 }, t.engineModel, t.kind);
    for await (const item of streamChat(t.url, body, ac.signal, f)) if (asm.push(item.chunk)) outputAt.push(performance.now() - start);
    if (!asm.usage) return { ok: false, m: null, error: "no usage" };
    return { ok: true, m: requestMetrics(outputAt, performance.now() - start, asm.usage) };
  } catch (e) {
    return { ok: false, m: null, error: (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Does this machine really run the model, and how fast? One short request loads it, a second one is timed, so the
 * speed is not the loading time. Throws with the engine's own reason when it cannot load or answer.
 */
export async function measureModel(t: BenchTarget, o: { maxTokens?: number; timeoutMs?: number; fetch?: Fetch } = {}): Promise<{ tps: number; ttftMs: number; loadMs: number; tokens: number }> {
  const timeoutMs = o.timeoutMs ?? 300_000;
  const run = async (prompt: string, maxTokens: number) => {
    const r = await one(t, prompt, maxTokens, o.fetch, timeoutMs);
    if (!r.m) throw new Error(r.error === "timeout" || /abort/i.test(r.error ?? "") ? `no complete answer within ${Math.round(timeoutMs / 1000)} s` : (r.error ?? "no answer"));
    if (!r.m.completionTokens) throw new Error("the engine answered with no text");
    return r.m;
  };
  const load = await run("Say hello.", 4);
  const m = await run(PROMPT(1), o.maxTokens ?? 48);
  // Engines that send a short answer in one piece give no gaps to time: use the whole request instead.
  const tps = m.decodeTps ?? (m.completionTokens * 1000) / Math.max(1, m.latencyMs);
  return { tps: Math.round(tps * 10) / 10 || 0.1, ttftMs: Math.round(m.ttftMs), loadMs: Math.round(load.latencyMs), tokens: m.completionTokens };
}

export async function runStep(t: BenchTarget, concurrency: number, o: { perStream?: number; maxTokens?: number; slo?: Slo; fetch?: Fetch } = {}): Promise<StepResult> {
  const perStream = o.perStream ?? 2;
  const slo = o.slo ?? DEFAULT_SLO;
  const results: { ok: boolean; m: RequestMetrics | null }[] = [];
  const start = performance.now();
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let k = 0; k < perStream; k++) results.push(await one(t, PROMPT(next++), o.maxTokens ?? 128, o.fetch));
    }),
  );
  const wallMs = performance.now() - start;
  const ok = results.filter((r) => r.ok && r.m).map((r) => r.m!);
  const errors = results.length - ok.length;
  const outputTokens = ok.reduce((a, m) => a + m.completionTokens, 0);
  const ttfts = ok.map((m) => m.ttftMs);
  const gaps = ok.map((m) => m.gapP95Ms).filter((x): x is number => x !== null);
  const ttftP95 = percentile(ttfts, 0.95);
  const gapWorst = gaps.length ? Math.max(...gaps) : null;
  let why: string | null = null;
  if (errors) why = `${errors} of ${results.length} requests failed`;
  else if (ttftP95 !== null && ttftP95 > slo.ttftMs) why = `TTFT p95 ${Math.round(ttftP95)} ms is over the ${slo.ttftMs} ms SLO`;
  else if (gapWorst !== null && gapWorst > slo.gapP95Ms) why = `worst p95 gap ${Math.round(gapWorst)} ms is over the ${slo.gapP95Ms} ms SLO`;
  return {
    concurrency,
    requests: results.length,
    errors,
    wallMs: Math.round(wallMs),
    outputTokens,
    tokensPerSec: Math.round((outputTokens * 10000) / wallMs) / 10,
    ttftP50Ms: percentile(ttfts, 0.5),
    ttftP95Ms: ttftP95,
    gapP95Ms: gapWorst,
    withinSlo: why === null,
    why,
  };
}

export async function concurrencyRamp(t: BenchTarget, o: { max?: number; minGain?: number; perStream?: number; maxTokens?: number; slo?: Slo; fetch?: Fetch; onStep?: (s: StepResult) => void } = {}): Promise<RampResult> {
  const max = Math.max(1, o.max ?? 64);
  const minGain = o.minGain ?? 0.05;
  const slo = o.slo ?? DEFAULT_SLO;
  const steps: StepResult[] = [];
  let capacity = 0;
  let stoppedBecause = `reached the maximum of ${max} streams`;
  for (let c = 1; c <= max; c = c * 2 > max && c < max ? max : c * 2) {
    const s = await runStep(t, c, { ...o, slo });
    steps.push(s);
    o.onStep?.(s);
    if (!s.withinSlo) {
      stoppedBecause = `at ${c} streams: ${s.why}`;
      break;
    }
    const prev = steps.at(-2);
    capacity = c;
    if (prev && s.tokensPerSec < prev.tokensPerSec * (1 + minGain)) {
      stoppedBecause = `throughput grew ${Math.round((s.tokensPerSec / prev.tokensPerSec - 1) * 100)} % from ${prev.concurrency} to ${c} streams: the engine is saturated`;
      break;
    }
    if (c === max) break;
  }
  return { steps, capacity: Math.max(1, capacity), stoppedBecause, slo };
}

export interface SpecResult {
  baseline: { tokensPerSec: number; ttftP50Ms: number | null };
  speculative: { tokensPerSec: number; ttftP50Ms: number | null };
  gain: number;
  recommend: boolean;
  why: string;
}

/** Final output tokens per second, one request at a time, plain vs speculative engine. */
export async function specCompare(plain: BenchTarget, spec: BenchTarget, o: { requests?: number; maxTokens?: number; minGain?: number; fetch?: Fetch } = {}): Promise<SpecResult> {
  const n = o.requests ?? 8;
  const minGain = o.minGain ?? 0.1;
  const run = async (t: BenchTarget) => {
    let tokens = 0;
    let ms = 0;
    const ttfts: number[] = [];
    for (let i = 0; i < n; i++) {
      const r = await one(t, PROMPT(i), o.maxTokens ?? 256, o.fetch);
      if (!r.ok || !r.m) throw new Error(`${t.url}: ${r.error}`);
      tokens += r.m.completionTokens;
      ms += r.m.latencyMs;
      ttfts.push(r.m.ttftMs);
    }
    return { tokensPerSec: Math.round((tokens * 10000) / ms) / 10, ttftP50Ms: percentile(ttfts, 0.5) };
  };
  const baseline = await run(plain);
  const speculative = await run(spec);
  const gain = Math.round((speculative.tokensPerSec / baseline.tokensPerSec - 1) * 1000) / 1000;
  const recommend = gain >= minGain;
  const why = recommend
    ? `speculation gives ${speculative.tokensPerSec} vs ${baseline.tokensPerSec} tok/s (+${Math.round(gain * 100)} %), counting the draft's time`
    : `speculation gives ${speculative.tokensPerSec} vs ${baseline.tokensPerSec} tok/s (${gain >= 0 ? "+" : ""}${Math.round(gain * 100)} %): below the ${Math.round(minGain * 100)} % bar, leave it off`;
  return { baseline, speculative, gain, recommend, why };
}
