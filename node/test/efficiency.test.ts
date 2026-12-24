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
