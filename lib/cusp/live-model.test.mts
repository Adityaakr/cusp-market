import assert from "node:assert/strict";
import { test } from "node:test";
import { LIVE_FALLBACK_MODEL, isLive, liveModels, pickLiveModel, spareModels } from "./live-model.ts";

const m = (id: string, endpoints: number) => ({ id, cusp: { endpoints } }) as never;

test("examples use a model that is live now", () => {
  const cat = [m("qwen/qwen3-8b", 0), m("openai/gpt-oss-20b", 1), m("google/gemma-4-26b-a4b-it", 2)];
  assert.equal(pickLiveModel(cat), "google/gemma-4-26b-a4b-it");
  assert.equal(pickLiveModel(cat, { except: "google/gemma-4-26b-a4b-it" }), "openai/gpt-oss-20b");
  assert.equal(pickLiveModel([m("qwen/qwen3-8b", 0)]), LIVE_FALLBACK_MODEL);
  assert.equal(pickLiveModel(null), LIVE_FALLBACK_MODEL);
  assert.equal(pickLiveModel([...cat, { id: "cusp/auto", cusp: { endpoints: 3, auto: true } } as never]), "google/gemma-4-26b-a4b-it", "a named model, not cusp/auto");
  assert.equal(isLive(cat, "qwen/qwen3-8b"), false);
  assert.equal(isLive(cat, "openai/gpt-oss-20b"), true);
});

test("examples prefer a live model that answers at once over one that thinks first", () => {
  const r = (id: string, endpoints: number, reasoning: boolean) => ({ id, cusp: { endpoints, supports: { tools: true, json: true, reasoning } } }) as never;
  // Today's catalogue: one endpoint each; the copied example should not wait for Qwen3 to think.
  const live = [r("qwen/qwen3-8b", 1, true), r("qwen/qwen3-4b", 0, true), r("openai/gpt-oss-20b", 1, true), r("google/gemma-4-26b-a4b-it", 1, false)];
  assert.equal(pickLiveModel(live), "google/gemma-4-26b-a4b-it");
  assert.equal(pickLiveModel([r("qwen/qwen3-8b", 3, true), r("google/gemma-4-26b-a4b-it", 1, false)]), "google/gemma-4-26b-a4b-it");
  assert.equal(pickLiveModel([r("qwen/qwen3-8b", 1, true), r("openai/gpt-oss-20b", 2, true)]), "openai/gpt-oss-20b", "among thinking models, the most endpoints");
});

test("among live models that answer at once, the fastest by its measured first token and speed", () => {
  const r = (id: string, reasoning: boolean, speed: { ttft_p50_ms: number; tps_p50: number } | null, endpoints = 1) => ({ id, cusp: { endpoints, speed, supports: { tools: true, json: true, reasoning } } }) as never;
  const slow = r("a/slow", false, { ttft_p50_ms: 6000, tps_p50: 90 }, 5);
  const fast = r("b/fast", false, { ttft_p50_ms: 400, tps_p50: 60 });
  assert.equal(pickLiveModel([slow, fast, r("c/thinks", true, { ttft_p50_ms: 100, tps_p50: 200 })]), "b/fast");
  assert.equal(pickLiveModel([r("d/unmeasured", false, null, 9), slow]), "a/slow", "a measured model before an unmeasured one");
  assert.equal(pickLiveModel([r("a/first", false, { ttft_p50_ms: 100, tps_p50: 50 }), r("b/second", false, { ttft_p50_ms: 1500, tps_p50: 200 })]), "b/second", "2.5 s to a 200-token answer beats 4.1 s");
});

test("a community model can be picked, but is never an example or a stand-in", () => {
  const mine = { id: "ada/tiny-27b", cusp: { endpoints: 1, community: true, speed: { ttft_p50_ms: null, tps_p50: 500 }, supports: { tools: false, json: false, reasoning: false } } } as never;
  assert.equal(pickLiveModel([mine]), LIVE_FALLBACK_MODEL);
  assert.equal(pickLiveModel([mine, m("openai/gpt-oss-20b", 1)]), "openai/gpt-oss-20b");
  assert.equal(liveModels([mine]).length, 1);
  assert.equal(spareModels([mine]).length, 0);
});
