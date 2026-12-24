import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG } from "../../install/src/models";
import { findGpu, GPUS, LIST_PRICES } from "../src/gpus";
import { GIB, kvBytes, memoryNeeded, SHAPES, shapeOf, sizeFor, vllmArgs, WORKING_BYTES } from "../src/sizing";

const gpu = (id: string) => findGpu(id)!;
const llama8b = [{ layers: 32, kvHeads: 8, headDim: 128 }];

test("the formula matches the worked example: 131,072 bytes a token, 8 GiB for 8 chats of 8,192 tokens", () => {
  assert.equal(kvBytes(llama8b, 1), 131_072);
  assert.equal(8 * kvBytes(llama8b, 8_192), 8 * GIB);
});

test("8 billion parameters with those chats and 2 GiB of working space: 16-bit misses 24 GiB, 8-bit and 4-bit fit", () => {
  const total = (bytesPerParam: number) => memoryNeeded(8e9 * bytesPerParam, llama8b, 8, 8_192, 2 * GIB) / GIB;
  assert.equal(total(2).toFixed(2), "24.90");
  assert.equal(total(1).toFixed(2), "17.45");
  assert.equal(total(0.5).toFixed(2), "13.73");
});

test("sliding-window layers stop growing at the window", () => {
  const oss = shapeOf("openai/gpt-oss-20b")!.groups;
  const perLayerToken = 2 * 8 * 64 * 2;
  assert.equal(kvBytes(oss, 128), 24 * perLayerToken * 128);
  assert.equal(kvBytes(oss, 8_192), 12 * perLayerToken * 8_192 + 12 * perLayerToken * 128);
});

test("every catalogue model with a vLLM build has memory figures", () => {
  assert.deepEqual(SHAPES.map((s) => s.id).sort(), CATALOG.filter((m) => m.vllm).map((m) => m.id).sort());
});

test("a full-length chat always fits the KV cache, so vLLM can start with the context we give it", () => {
  for (const s of SHAPES) {
    for (const g of GPUS) {
      for (const n of [1, 2, 4]) {
        const z = sizeFor(s.id, g, n, s.contextLength);
        if (!z.fits) continue;
        const budget = n * (g.memoryGiB * GIB * 0.9 - WORKING_BYTES) - s.weightBytes;
        assert.ok(kvBytes(s.groups, z.maxModelLen) <= budget, `${s.id} on ${n} x ${g.id}`);
        assert.ok(z.maxModelLen <= s.contextLength);
        assert.ok(z.capacity >= 1);
      }
    }
  }
});

test("an 8B model on a 22.5 GiB card gets a shorter context instead of a crash at startup", () => {
  assert.equal(sizeFor("qwen/qwen3-8b", gpu("rtx4090")).maxModelLen, 32_768);
  const l4 = sizeFor("qwen/qwen3-8b", gpu("l4"));
  assert.equal(l4.fits, true);
  assert.ok(l4.maxModelLen < 32_768 && l4.maxModelLen >= 8_192, l4.why);
});

test("Gemma 4 26B does not fit 48 GB, fits one 80 GB card, and fits two 48 GB cards split", () => {
  assert.equal(sizeFor("google/gemma-4-26b-a4b-it", gpu("a6000")).fits, false);
  assert.equal(sizeFor("google/gemma-4-26b-a4b-it", gpu("h100")).fits, true);
  assert.equal(sizeFor("google/gemma-4-26b-a4b-it", gpu("a6000"), 2).fits, true);
});

test("a split that vLLM cannot make, and a model without figures, are refused", () => {
  assert.throws(() => sizeFor("qwen/qwen3-8b", gpu("l4"), 3), /1, 2, 4 or 8/);
  assert.throws(() => sizeFor("nope/nope", gpu("l4")), /no memory figures/);
});

test("vLLM serves the pinned revision with the sized context", () => {
  const a = vllmArgs(sizeFor("openai/gpt-oss-20b", gpu("rtx4090")));
  const get = (f: string) => a[a.indexOf(f) + 1];
  assert.equal(get("--revision"), CATALOG.find((m) => m.id === "openai/gpt-oss-20b")!.vllm!.revision);
  assert.equal(get("--max-model-len"), "32768");
  assert.equal(get("--tool-call-parser"), "openai");
  assert.equal(vllmArgs(sizeFor("google/gemma-4-26b-a4b-it", gpu("h200"))).includes("--tool-call-parser"), false);
});

test("GPU names: aliases resolve, and every priced GPU is one that provider offers", () => {
  assert.equal(findGpu("RTX 4090")?.id, "rtx4090");
  assert.equal(findGpu("nvidia-a100-80gb")?.id, "a100-80gb");
  assert.equal(findGpu("a100"), undefined, "40 GB or 80 GB: ask");
  for (const [p, t] of Object.entries(LIST_PRICES)) for (const id of Object.keys(t!.usdPerHour)) assert.ok(findGpu(id)?.names[p as "runpod"], `${p} ${id}`);
});
