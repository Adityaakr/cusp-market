/** Inference-efficiency pieces: request metrics, memory math, engine presets, the concurrency ramp. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MetricsWindow, meetsSlo, requestMetrics } from "../src/request-metrics";

test("request metrics: TTFT, gaps, decode speed and cache hits from chunk times and engine usage", () => {
  const m = requestMetrics([100, 120, 140, 160, 260], 300, { prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 768 } });
  assert.equal(m.ttftMs, 100);
  assert.equal(m.gapMeanMs, 40);
  assert.equal(m.gapP95Ms, 100);
  assert.equal(m.gapMaxMs, 100);
  assert.equal(m.decodeTps, 25); // 4 tokens after the first in 160 ms
  assert.equal(m.cachedTokens, 768);
  assert.equal(m.prefillTokens, 232);
  assert.equal(meetsSlo(m), true);
  assert.equal(meetsSlo(m, { ttftMs: 2000, gapP95Ms: 50 }), false);
  const single = requestMetrics([80], 90, { prompt_tokens: 10, completion_tokens: 1 });
  assert.equal(single.gapMeanMs, null);
  assert.equal(single.decodeTps, null);
});

test("metrics window: percentiles, cache-hit ratio and goodput over failed requests too", () => {
  const w = new MetricsWindow(10);
  for (let i = 0; i < 8; i++) w.add(true, requestMetrics([100 + i * 10, 120 + i * 10], 200, { prompt_tokens: 100, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 50 } }));
  w.add(true, requestMetrics([5000, 5020], 5100, { prompt_tokens: 100, completion_tokens: 2 }));
  w.add(false, null);
  const s = w.summary();
  assert.equal(s.n, 10);
  assert.equal(s.failed, 1);
  assert.equal(s.goodput, 0.8);
  assert.equal(s.cacheHitRatio, Math.round((400 / 900) * 1000) / 1000);
  assert.equal(s.ttftP50Ms, 140);
});

import { bitsPerWeight, KNOWN_ARCH, kvBytes, planModel, recommend } from "../src/sizing";

const M4_24 = { ramGb: 24, gpus: [], unifiedMemory: true };
const RTX4090 = { ramGb: 64, gpus: [{ name: "RTX 4090", vramGb: 24 }], unifiedMemory: false };

test("memory math: weights, KV per token, budget and streams, shown line by line", () => {
  const p = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "Q4_K_M", hw: M4_24 });
  assert.equal(p.kvBytesPerToken, 2 * 36 * 8 * 128 * 2);
  assert.ok(Math.abs(p.weightsGb - (8.19e9 * 4.85) / 8 / 1e9) < 1e-9);
  assert.equal(p.budget.usableGb, 24 * 0.7);
  // (16.8 − 4.965 − 1) GB × 0.9 / (147456 B × 8192) per stream
  assert.equal(p.streams, Math.floor(((16.8e9 - (8.19e9 * 4.85) / 8 - 1e9) * 0.9) / (147456 * 8192)));
  assert.equal(p.lines.length, 5);
  assert.match(p.lines[1]!, /2 × 36 layers × 8 KV heads × 128 dims × 2 B/);
  const bf16 = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "bf16", hw: { ramGb: 16, gpus: [{ name: "x", vramGb: 12 }], unifiedMemory: false } });
  assert.equal(bf16.fits, false);
  assert.match(bf16.lines.at(-1)!, /weights alone need more/);
  const file = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "Q4_K_M", hw: M4_24, weightsBytes: 5.03e9 });
  assert.equal(file.weightsFrom, "file");
  assert.equal(file.weightsGb, 5.03);
});

test("memory math: fp8 KV halves the cache; sliding-window layers hold only their window", () => {
  assert.equal(kvBytes("fp8"), 1);
  assert.equal(kvBytes(null), 2);
  assert.equal(bitsPerWeight("int4"), 4.25);
  assert.equal(bitsPerWeight("BF16"), 16);
  const a = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "bf16", hw: RTX4090 });
  const b = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "bf16", hw: RTX4090, kvDtype: "fp8" });
  assert.ok(b.streams >= a.streams * 2 - 1);
  const oss = planModel({ model: "openai/gpt-oss-20b", arch: KNOWN_ARCH["openai/gpt-oss-20b"]!, quantization: "mxfp4", hw: RTX4090 });
  const dense = planModel({ model: "x", arch: { ...KNOWN_ARCH["openai/gpt-oss-20b"]!, slidingLayers: 0 }, quantization: "mxfp4", hw: RTX4090 });
  assert.ok(oss.streams > dense.streams, "sliding-window layers make room for more streams");
  assert.match(oss.lines[0]!, /32 experts; 3\.6B active/);
});

test("recommend: the larger model at 4 bits over a smaller one at 16, if it fits enough streams", () => {
  const c = (model: string, quantization: string) => ({ model, arch: KNOWN_ARCH[model]!, quantization, hw: M4_24 });
  const r = recommend([c("qwen/qwen3-4b", "bf16"), c("qwen/qwen3-8b", "Q4_K_M"), c("qwen/qwen3-8b", "bf16")]);
  assert.equal(r.best?.model, "qwen/qwen3-8b");
  assert.equal(r.best?.quantization, "Q4_K_M");
  const big = recommend([c("qwen/qwen3-8b", "bf16"), c("qwen/qwen3-8b", "Q8_0")]);
  assert.equal(big.best?.quantization, "Q8_0", "bf16 8B leaves too little KV on 24 GB unified memory");
});

import { enginePreset, parallelism, specBreakEven, specSpeedup } from "../src/presets";

test("presets: vLLM and SGLang get prefix caching, chunked prefill and the planned streams and context", () => {
  const plan = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "bf16", hw: RTX4090 });
  const v = enginePreset({ engine: "vllm", model: "qwen/qwen3-8b", repo: "Qwen/Qwen3-8B", commit: "abc123", servedName: "qwen3-8b", plan, hw: RTX4090 });
  const cmd = v.commands[0]!;
  for (const flag of ["--enable-prefix-caching", "--enable-chunked-prefill", `--max-num-seqs ${plan.streams}`, `--max-model-len ${plan.contextPerStream}`, "--revision abc123", "--reasoning-parser qwen3", "--tool-call-parser hermes"]) assert.ok(cmd.includes(flag), `${flag} in ${cmd}`);
  assert.deepEqual(v.features, { continuousBatching: true, chunkedPrefill: true, prefixCaching: true, flashAttention: true });
  assert.ok(v.speculative?.includes("--speculative-config"));
  const s = enginePreset({ engine: "sglang", model: "qwen/qwen3-8b", repo: "Qwen/Qwen3-8B", servedName: "qwen3-8b", plan, hw: RTX4090 });
  assert.ok(s.commands[0]!.includes("--chunked-prefill-size 8192") && s.commands[0]!.includes(`--max-running-requests ${plan.streams}`));
});

test("presets: llama.cpp splits context across slots, with flash attention and prompt-cache reuse", () => {
  const plan = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "Q4_K_M", hw: M4_24 });
  const l = enginePreset({ engine: "llama.cpp", model: "qwen/qwen3-8b", repo: "Qwen/Qwen3-8B-GGUF", file: "Qwen3-8B-Q4_K_M.gguf", servedName: "qwen3-8b", plan, hw: M4_24 });
  const cmd = l.commands[0]!;
  assert.ok(cmd.includes("-hf Qwen/Qwen3-8B-GGUF:Q4_K_M"), cmd);
  assert.ok(cmd.includes(`-c ${plan.contextPerStream * plan.streams}`) && cmd.includes(`-np ${plan.streams}`));
  assert.ok(cmd.includes("--flash-attn on") && cmd.includes("--cache-reuse 256") && cmd.includes("--jinja"));
  assert.equal(l.features.chunkedPrefill, false);
  const o = enginePreset({ engine: "ollama", model: "qwen/qwen3-8b", repo: "Qwen/Qwen3-8B-GGUF", file: "Qwen3-8B-Q4_K_M.gguf", servedName: "qwen3-8b", plan, hw: M4_24 });
  assert.equal(o.env.OLLAMA_NUM_PARALLEL, String(plan.streams));
  assert.equal(o.env.OLLAMA_FLASH_ATTENTION, "1");
  assert.equal(o.env.OLLAMA_KEEP_ALIVE, "-1");
});

test("multi-GPU: replicas when the model fits one GPU; tensor parallel (NVLink) when it does not; experts in parallel", () => {
  const four = (vramGb: number, interconnect: "nvlink" | "pcie") => ({ ramGb: 256, gpus: Array.from({ length: 4 }, () => ({ name: "g", vramGb })), unifiedMemory: false, interconnect });
  const small = planModel({ model: "qwen/qwen3-8b", arch: KNOWN_ARCH["qwen/qwen3-8b"]!, quantization: "bf16", hw: four(80, "pcie") });
  const r = parallelism({ plan: small, hw: four(80, "pcie") });
  assert.deepEqual([r.replicas, r.tensorParallel], [4, 1]);
  const v = enginePreset({ engine: "vllm", model: "qwen/qwen3-8b", repo: "Qwen/Qwen3-8B", servedName: "q", plan: small, hw: four(80, "pcie") });
  assert.equal(v.urls.length, 4);
  assert.match(v.commands[3]!, /^CUDA_VISIBLE_DEVICES=3 .*--port 8003/);
  const big = { ...small, weightsGb: 20 };
  const t = parallelism({ plan: big, hw: four(16, "nvlink"), experts: 32 });
  assert.equal(t.tensorParallel, 2);
  assert.equal(t.replicas, 2);
  assert.equal(t.expertParallel, true);
  assert.ok(parallelism({ plan: big, hw: four(16, "pcie") }).notes.some((n) => /PCIe/.test(n)));
});

test("speculative decoding: speed-up formula and break-even acceptance", () => {
  assert.equal(specSpeedup(0, 4, 0.05), 1 / 1.2);
  assert.ok(specSpeedup(0.8, 4, 0.05) > 2);
  const be = specBreakEven(4, 0.05);
  assert.ok(Math.abs(specSpeedup(be, 4, 0.05) - 1) < 0.01);
  assert.ok(specBreakEven(4, 0.2) > be, "a costlier draft needs more acceptance");
});

import { concurrencyRamp, specCompare } from "../src/bench";
import { FakeEngine } from "./fake-engine";

test("concurrency ramp: capacity is the last step inside the gap SLO on an engine that slows with load", async () => {
  // 30 ms per chunk alone, +8 ms per other stream: 1 → 30 ms, 2 → 38, 4 → 54, 8 → 86, 16 → 150 ms per chunk, so
  // throughput grows (33 → 53 → 74 → 93 → 107 tok/s) while the gap crosses a 118 ms SLO (midway, so timer jitter on
  // a loaded machine does not flip a step) at 16 streams. 30 tokens make p95 the second-largest gap, not the largest.
  const e = new FakeEngine({ delayMs: 30, contentionMs: 8 });
  await e.start();
  try {
    const steps: number[] = [];
    const r = await concurrencyRamp({ url: e.url, kind: "llama.cpp", engineModel: "qwen3-8b" }, { max: 32, perStream: 1, maxTokens: 30, slo: { ttftMs: 5000, gapP95Ms: 118 }, minGain: 0.01, onStep: (s) => steps.push(s.concurrency) });
    assert.deepEqual(steps.slice(0, 5), [1, 2, 4, 8, 16], JSON.stringify(r.steps.map((s) => [s.concurrency, s.tokensPerSec, s.gapP95Ms, s.why])));
    assert.equal(r.capacity, 8);
    assert.match(r.stoppedBecause, /at 16 streams: worst p95 gap \d+ ms is over the 118 ms SLO/);
    assert.ok(r.steps[3]!.tokensPerSec > r.steps[0]!.tokensPerSec, "batching raised throughput before the SLO broke");
  } finally {
    await e.stop();
  }
});

test("concurrency ramp: stops when throughput stops growing, and on errors", async () => {
  const flat = new FakeEngine({ delayMs: 1, contentionMs: 20 });
  await flat.start();
  const bad = new FakeEngine({ failStatus: 500 });
  await bad.start();
  try {
    const r = await concurrencyRamp({ url: flat.url, kind: "llama.cpp", engineModel: "m" }, { max: 16, perStream: 1, maxTokens: 16, slo: { ttftMs: 60_000, gapP95Ms: 60_000 }, minGain: 0.5 });
    assert.match(r.stoppedBecause, /saturated/);
    const b = await concurrencyRamp({ url: bad.url, kind: "llama.cpp", engineModel: "m" }, { max: 4, perStream: 1 });
    assert.equal(b.capacity, 1);
    assert.match(b.stoppedBecause, /at 1 streams: 1 of 1 requests failed/);
  } finally {
    await flat.stop();
    await bad.stop();
  }
});

test("speculative decoding is recommended only when final tokens per second beat the plain engine", async () => {
  const plain = new FakeEngine({ delayMs: 6 });
  const fast = new FakeEngine({ delayMs: 2 });
  await plain.start();
  await fast.start();
  try {
    const t = (url: string) => ({ url, kind: "llama.cpp" as const, engineModel: "m" });
    const yes = await specCompare(t(plain.url), t(fast.url), { requests: 2, maxTokens: 20 });
    assert.equal(yes.recommend, true);
    const no = await specCompare(t(fast.url), t(plain.url), { requests: 2, maxTokens: 20 });
    assert.equal(no.recommend, false);
    assert.match(no.why, /leave it off/);
  } finally {
    await plain.stop();
    await fast.stop();
  }
});
