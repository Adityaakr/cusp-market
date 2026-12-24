/**
 * Samples an engine's Prometheus endpoint during a run: peak KV-cache use, the longest queue, and prefix-cache
 * counters. Names are from each engine's docs (vLLM usage/metrics, SGLang production metrics, llama-server README).
 * llama-server documents no KV-use gauge, so its peak stays null.
 */
interface Names {
  kvUse?: string[];
  running: string[];
  waiting: string[];
  cacheQueries?: string[];
  cacheHits?: string[];
}

export const ENGINE_METRICS: Record<string, Names> = {
  vllm: { kvUse: ["vllm:kv_cache_usage_perc"], running: ["vllm:num_requests_running"], waiting: ["vllm:num_requests_waiting"], cacheQueries: ["vllm:prefix_cache_queries", "vllm:prefix_cache_queries_total"], cacheHits: ["vllm:prefix_cache_hits", "vllm:prefix_cache_hits_total"] },
  sglang: { kvUse: ["sglang:token_usage"], running: ["sglang:num_running_reqs"], waiting: ["sglang:num_queue_reqs"] },
  "llama.cpp": { running: ["llamacpp:requests_processing"], waiting: ["llamacpp:requests_deferred"] },
  stub: { kvUse: ["cusp_stub:kv_cache_usage"], running: ["cusp_stub:requests_running"], waiting: ["cusp_stub:requests_waiting"], cacheQueries: ["cusp_stub:prefix_cache_queries_total"], cacheHits: ["cusp_stub:prefix_cache_hits_total"] },
};

/** Sum of each metric's samples across its label sets. */
export function parsePrometheus(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^([a-zA-Z_:][\w:]*)(?:\{.*\})?\s+(\S+)/.exec(line);
    if (!m) continue;
    const v = Number(m[2]);
    if (Number.isFinite(v)) out.set(m[1]!, (out.get(m[1]!) ?? 0) + v);
  }
  return out;
}

export interface EngineSample {
  engine: string;
  kvUse: number | null;
  running: number | null;
  waiting: number | null;
  cacheQueries: number | null;
  cacheHits: number | null;
}

export function readSample(text: string): EngineSample | null {
  const m = parsePrometheus(text);
  const get = (names?: string[]) => names?.map((n) => m.get(n)).find((v) => v !== undefined) ?? null;
  for (const [engine, n] of Object.entries(ENGINE_METRICS)) {
    const s = { engine, kvUse: get(n.kvUse), running: get(n.running), waiting: get(n.waiting), cacheQueries: get(n.cacheQueries), cacheHits: get(n.cacheHits) };
    if (s.running !== null || s.waiting !== null) return s;
  }
  return null;
}

export interface EnginePeaks {
  engine: string | null;
  samples: number;
  /** Peak share of the KV cache in use, 0 to 1. */
  peakKvUse: number | null;
  peakRunning: number | null;
  peakWaiting: number | null;
  /** Prefix-cache hits over queries during the run, in tokens. */
  cacheHitShare: number | null;
}

export class EngineSampler {
  private seen: EngineSample[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly url: string,
    private readonly everyMs = 250,
  ) {}

  private async sample(): Promise<void> {
    try {
      const r = await fetch(this.url, { signal: AbortSignal.timeout(2000) });
      const s = r.ok ? readSample(await r.text()) : null;
      if (s) this.seen.push(s);
    } catch {
      /* a missed sample is not an error in the run */
    }
  }

  async start(): Promise<void> {
    await this.sample();
    if (!this.seen.length) throw new Error(`${this.url} has no metrics this harness knows (vLLM, SGLang with --enable-metrics, llama-server with --metrics)`);
    this.timer = setInterval(() => void this.sample(), this.everyMs);
  }

  async stop(): Promise<EnginePeaks> {
    if (this.timer) clearInterval(this.timer);
    await this.sample();
    const peak = (f: (s: EngineSample) => number | null) => {
      const xs = this.seen.map(f).filter((v): v is number => v !== null);
      return xs.length ? Math.max(...xs) : null;
    };
    const [a, b] = [this.seen[0], this.seen.at(-1)];
    const queries = a?.cacheQueries != null && b?.cacheQueries != null ? b.cacheQueries - a.cacheQueries : 0;
    return {
      engine: a?.engine ?? null,
      samples: this.seen.length,
      peakKvUse: peak((s) => s.kvUse),
      peakRunning: peak((s) => s.running),
      peakWaiting: peak((s) => s.waiting),
      cacheHitShare: queries > 0 ? (b!.cacheHits! - a!.cacheHits!) / queries : null,
    };
  }
}
