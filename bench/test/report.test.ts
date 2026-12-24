import { strict as assert } from "node:assert";
import { test } from "node:test";

import { compare, NotComparable, renderComparison } from "../src/compare";
import { parsePrometheus, readSample } from "../src/engine-metrics";
import { DEFAULT_SLO, meetsSlo, type Outcome, type RequestRecord } from "../src/metrics";
import { renderRun, summarizeRun, warnings } from "../src/report";
import type { Run } from "../src/run";
import { bootstrap, mcnemar, percentile, rng } from "../src/stats";

const rec = (i: number, p: { outcome?: Outcome; correct?: boolean; onTime?: boolean; ttft?: number; billed?: string; job?: string } = {}): RequestRecord => {
  const outcome = p.outcome ?? "ok";
  const ok = outcome === "ok";
  return {
    i, atMs: i * 10, lagMs: 0, q: "q", doc: null, job: p.job ?? null, outcome, httpStatus: 200, error: null,
    client: { ttftMs: ok ? (p.ttft ?? 100) : null, meanGapMs: ok ? 10 : null, p95GapMs: ok ? 12 : null, maxGapMs: ok ? 15 : null, lastTokenMs: ok ? (p.ttft ?? 100) + 200 : null, totalMs: (p.ttft ?? 100) + 210 },
    node: { ttftMs: null, latencyMs: null, queueMs: null, prefillMs: null, decodeMs: null },
    gateway: null,
    tokens: ok ? { prompt: 100, cached: 40, completion: 21 } : null, finishReason: "stop", reply: "x",
    correct: ok && (p.correct ?? true), onTime: ok && (p.onTime ?? true), billedMicro: p.billed ?? null, provider: null, requestId: null, receiptOk: null,
  };
};

const runOf = (name: string, requests: RequestRecord[], pins: Record<string, string> = {}, usdPerHour: number | null = null, wallMs = 60_000): Run => ({
  v: 1, name, startedAt: "2026-12-24T00:00:00.000Z",
  workload: { trace: "t", traceHash: "h", qualityHash: "q", cache: "cold", slo: DEFAULT_SLO, timeoutMs: 1000, suffix: "" },
  setup: { target: "engine", model: "m", pins }, cost: { usdPerHour }, engine: null, primed: 0, wallMs,
  summary: summarizeRun(requests, wallMs, { usdPerHour }), requests,
});

/** `n` requests of which the first `pass` are correct and on time. */
const batch = (n: number, pass: number) => Array.from({ length: n }, (_, i) => rec(i, { correct: i < pass }));

test("the guide's worked example: cost per 1,000 passing replies of set-ups A, B and C", () => {
  // One minute each; $0.06, $0.06 and $0.08 of spend; 90 of 100, 84 of 140 and 136 of 160 pass.
  const cost = (n: number, pass: number, usd: number) => summarizeRun(batch(n, pass), 60_000, { usdPerHour: usd * 60 }).hardwareUsdPer1000!.toFixed(2);
  assert.deepEqual([cost(100, 90, 0.06), cost(140, 84, 0.06), cost(160, 136, 0.08)], ["0.67", "0.71", "0.59"]);
});

test("a finished reply passes only when it is correct and on time", () => {
  const s = summarizeRun([rec(0), rec(1, { correct: false }), rec(2, { onTime: false }), rec(3, { outcome: "timeout" })], 1000, { usdPerHour: null });
  assert.deepEqual([s.passed, s.correct, s.onTime, s.outcomes.timeout, s.passShare], [1, 2, 2, 1, 0.25]);
  assert.equal(s.goodputRps, 1);
});

test("timeouts are counted, not averaged in", () => {
  const s = summarizeRun([rec(0, { ttft: 100 }), rec(1, { outcome: "timeout", ttft: 60_000 })], 1000, { usdPerHour: null });
  assert.equal(s.ttftMs.n, 1);
  assert.equal(s.ttftMs.max, 100);
});

test("latency targets: a missing measurement misses, a one-token reply has no gap, null is not applied", () => {
  const t = { ttftMs: 100, meanGapMs: null, p95GapMs: null, maxGapMs: null, lastTokenMs: 100, totalMs: 110 };
  assert.equal(meetsSlo(t, 1, DEFAULT_SLO), true);
  assert.equal(meetsSlo(t, 2, DEFAULT_SLO), false);
  assert.equal(meetsSlo({ ...t, ttftMs: null }, 1, DEFAULT_SLO), false);
  assert.equal(meetsSlo({ ...t, ttftMs: 9e9 }, 1, { ttftMs: null, meanGapMs: null, lastTokenMs: null }), true);
});

test("an agent job is as slow as its slowest call and passes only whole", () => {
  const s = summarizeRun([rec(0, { job: "a", ttft: 100 }), rec(1, { job: "a", ttft: 500 }), rec(2, { job: "b" }), rec(3, { job: "b", correct: false })], 1000, { usdPerHour: null });
  assert.equal(s.jobs!.jobs, 2);
  assert.equal(s.jobs!.allPassed, 1);
  assert.equal(s.jobs!.doneMs.max, 710);
});

test("unknown values stay unknown", () => {
  const r = { ...rec(0), tokens: { prompt: 10, cached: null, completion: 5 } };
  const s = summarizeRun([r], 1000, { usdPerHour: null });
  assert.deepEqual([s.tokens.cached, s.tokens.cachedShare, s.billedUsd, s.hardwareUsdPer1000, s.receipts], [null, null, null, null, null]);
  assert.match(renderRun(runOf("x", [r])), /cache: not reported/);
  assert.equal(summarizeRun([rec(0, { correct: false })], 1000, { usdPerHour: 1 }).hardwareUsdPer1000, null);
});

test("a run on the stub, or with rate limits, warns", () => {
  const w = warnings(runOf("x", [rec(0), rec(1, { outcome: "rate_limited" })], { engine: "cusp-bench stub" })).join(" ");
  assert.match(w, /rate limit/);
  assert.match(w, /say nothing about a real model/);
});

test("compare refuses different traffic and more than one change", () => {
  const a = runOf("a", batch(100, 95), { engine: "v1", quant: "int8" });
  const other = { ...a, workload: { ...a.workload, traceHash: "other" } };
  assert.throws(() => compare(a, other), NotComparable);
  const two = runOf("b", batch(100, 95), { engine: "v2", quant: "int4" });
  assert.throws(() => compare(a, two), /2 settings changed at once \(engine, quant\)/);
  assert.equal(compare(a, two, { allowMultiple: true }).changes.length, 2);
  assert.match(renderComparison(compare(a, a)), /Nothing was changed/);
});

test("the guide's rule: rule out a set-up that misses the target, then compare cost", () => {
  // A passes 90%, C passes 85% and is cheaper per pass: at a 90% target only A qualifies.
  const a = runOf("A", batch(1000, 900), { gpu: "a" }, 4);
  const c = runOf("C", batch(1000, 850), { gpu: "c" }, 2);
  assert.equal(compare(a, c, { minPass: 0.9 }).verdict, "a");
  const cheap = compare(a, c, { minPass: 0.8 });
  assert.equal(cheap.verdict, "b");
  assert.equal(cheap.cost!.basis, "hardware");
  assert.equal(compare(a, c, { minPass: 0.95 }).verdict, "neither");
});

test("a small difference is called unclear", () => {
  const a = runOf("a", batch(100, 95), { x: "1" }, 1);
  const b = runOf("b", batch(100, 96), { x: "2" }, 1);
  assert.equal(compare(a, b).verdict, "unclear");
});

test("billed cost is used when the hardware cost is unknown", () => {
  const with$ = (micro: string) => Array.from({ length: 200 }, (_, i) => rec(i, { billed: micro }));
  const c = compare(runOf("a", with$("200"), { x: "1" }), runOf("b", with$("100"), { x: "2" }));
  assert.equal(c.cost!.basis, "billed");
  assert.equal(c.cost!.ratio, 0.5);
  assert.equal(c.verdict, "b");
});

test("latency is compared only over requests that finished in both runs", () => {
  const a = runOf("a", [rec(0, { ttft: 100 }), rec(1, { ttft: 9000 })], { x: "1" });
  const b = runOf("b", [rec(0, { ttft: 100 }), rec(1, { outcome: "timeout" })], { x: "2" });
  const d = compare(a, b).deltas.find((x) => x.name === "First token, p95")!;
  assert.deepEqual([d.a, d.b], [100, 100]);
});

test("a p95 is judged only on enough requests; a median always", () => {
  const slow = (n: number, ms: number) => Array.from({ length: n }, (_, i) => rec(i, { ttft: ms + (i % 7) }));
  const clear = (n: number, name: string) => compare(runOf("a", slow(n, 100), { x: "1" }), runOf("b", slow(n, 200), { x: "2" })).deltas.find((d) => d.name === name)!.clear;
  assert.equal(clear(24, "First token, p95"), null);
  assert.equal(clear(24, "First token, median"), true);
  assert.equal(clear(100, "First token, p95"), true);
  assert.match(renderComparison(compare(runOf("a", slow(24, 100)), runOf("b", slow(24, 100)))), /too few requests/);
});

test("statistics: nearest rank, exact McNemar, repeatable bootstrap", () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95), 95);
  assert.equal(mcnemar(0, 0), 1);
  assert.ok(Math.abs(mcnemar(0, 6) - 2 / 64) < 1e-12);
  assert.equal(mcnemar(5, 5), 1);
  assert.ok(mcnemar(400, 600) < 1e-9);
  const mean = (idx: number[]) => idx.reduce((a, b) => a + b, 0) / idx.length;
  assert.deepEqual(bootstrap(50, mean, 7), bootstrap(50, mean, 7));
  assert.equal(bootstrap(0, () => 1), null);
  const r = rng(1);
  for (let i = 0; i < 1000; i++) assert.ok(((x) => x >= 0 && x < 1)(r()));
});

test("engine metrics: label sets add up and each engine is recognised", () => {
  const vllm = "# HELP x y\nvllm:num_requests_running{engine=\"0\"} 2.0\nvllm:num_requests_running{engine=\"1\"} 3.0\nvllm:num_requests_waiting{engine=\"0\"} 1\nvllm:kv_cache_usage_perc{engine=\"0\"} 0.5\nvllm:prefix_cache_queries_total{engine=\"0\"} 100\nvllm:prefix_cache_hits_total{engine=\"0\"} 40\n";
  assert.equal(parsePrometheus(vllm).get("vllm:num_requests_running"), 5);
  assert.deepEqual(readSample(vllm), { engine: "vllm", kvUse: 0.5, running: 5, waiting: 1, cacheQueries: 100, cacheHits: 40 });
  assert.equal(readSample("sglang:num_queue_reqs 4\nsglang:token_usage 0.2\n")!.waiting, 4);
  assert.equal(readSample("llamacpp:requests_deferred 2\n")!.kvUse, null);
  assert.equal(readSample("other_metric 1\n"), null);
});

test("the default latency targets are the ones the reputation score uses", async () => {
  const w = (await import(new URL("../../verifier/src/score/window.ts", import.meta.url).href)) as { SLO_TTFT_MS: number; SLO_TPS: number };
  assert.equal(DEFAULT_SLO.ttftMs, w.SLO_TTFT_MS);
  assert.equal(DEFAULT_SLO.meanGapMs, 1000 / w.SLO_TPS);
});
