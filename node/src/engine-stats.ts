/**
 * The engine's own load gauges, scraped from its Prometheus `/metrics`: requests running, requests waiting, and how
 * full the KV cache is. They ride on status frames as an unsigned `stats` object so the gateway can route around a
 * node whose cache is full or whose queue is growing (docs/spec.md section 5; heartbeat stats are not signed).
 *
 * Names read, per engine (any replica answering adds to the totals; the KV figure is the fullest replica):
 * - vLLM: `vllm:num_requests_running`, `vllm:num_requests_waiting`, `vllm:kv_cache_usage_perc` (older builds:
 *   `vllm:gpu_cache_usage_perc`; both are a 0 to 1 fraction despite the name);
 * - SGLang: `sglang:num_running_reqs`, `sglang:num_queue_reqs`, `sglang:token_usage`;
 * - llama.cpp (`--metrics`): `llamacpp:requests_processing`, `llamacpp:requests_deferred`, and
 *   `llamacpp:kv_cache_usage_ratio` where the build still exports it.
 * Ollama, LM Studio and mlx_lm export no metrics: no stats are sent for them.
 */
import type { Fetch } from "./engines/types";

export interface EngineStats {
  /** Sequences the engine is decoding now. */
  running: number | null;
  /** Requests queued inside the engine, waiting for a slot or for KV space. */
  waiting: number | null;
  /** KV cache in use, 0 to 1. */
  kvUsage: number | null;
  /** Unix ms of the scrape. */
  at: number;
}

const RUNNING = ["vllm:num_requests_running", "sglang:num_running_reqs", "llamacpp:requests_processing"];
const WAITING = ["vllm:num_requests_waiting", "sglang:num_queue_reqs", "llamacpp:requests_deferred"];
const KV = ["vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc", "sglang:token_usage", "llamacpp:kv_cache_usage_ratio"];

/** Prometheus text format → metric name → value, summed over label sets. Comments and histograms' parts are kept by name. */
export function parsePrometheus(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})?\s+(\S+)/.exec(line);
    if (!m) continue;
    const v = Number(m[3]);
    if (!Number.isFinite(v)) continue;
    out.set(m[1]!, (out.get(m[1]!) ?? 0) + v);
  }
  return out;
}

const first = (m: Map<string, number>, names: string[]): number | null => {
  for (const n of names) if (m.has(n)) return m.get(n)!;
  return null;
};

export function statsFromMetrics(text: string, at = Date.now()): EngineStats | null {
  const m = parsePrometheus(text);
  const s = { running: first(m, RUNNING), waiting: first(m, WAITING), kvUsage: first(m, KV), at };
  if (s.running === null && s.waiting === null && s.kvUsage === null) return null;
  if (s.kvUsage !== null) s.kvUsage = Math.min(1, Math.max(0, s.kvUsage));
  return s;
}

/** Scrape every replica; null when none exports a known gauge. */
export async function scrapeEngineStats(urls: string[], f: Fetch = fetch, timeoutMs = 1500): Promise<EngineStats | null> {
  const each = await Promise.all(
    urls.map(async (u) => {
      try {
        const r = await f(`${u.replace(/\/+$/, "")}/metrics`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) return null;
        return statsFromMetrics(await r.text());
      } catch {
        return null;
      }
    }),
  );
  const got = each.filter((x): x is EngineStats => !!x);
  if (!got.length) return null;
  const sum = (k: "running" | "waiting") => (got.some((g) => g[k] !== null) ? got.reduce((a, g) => a + (g[k] ?? 0), 0) : null);
  const kv = got.map((g) => g.kvUsage).filter((x): x is number => x !== null);
  return { running: sum("running"), waiting: sum("waiting"), kvUsage: kv.length ? Math.max(...kv) : null, at: Date.now() };
}
