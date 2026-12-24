import assert from "node:assert/strict";
import { test } from "node:test";
import { LIVE_FALLBACK_MODEL, isLive, pickLiveModel } from "./live-model.ts";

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
