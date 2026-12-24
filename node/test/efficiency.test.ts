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
