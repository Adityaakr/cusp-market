/**
 * The launch catalogue: December 2026 volume leaders, sourced prices, and the one retired model kept for
 * continuity. Run: npm run test:cusp
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MODELS, blendedSpot, isStubModel, modelInfo, registerModels } from "./models.ts";

test("the catalogue opens on the models that carry volume, not the retired ones", () => {
  const serving = MODELS.filter((m) => m.status === "serving").map((m) => m.name);
  assert.deepEqual(serving, ["DeepSeek V4.1 Flash 1017", "GLM-5.3", "Kimi K3.1 Pro", "MiniMax M3.1 Flash", "Nemotron 3 Ultra"]);
  for (const gone of ["gpt-oss-120b", "Qwen3 32B", "DeepSeek V3.1", "Mistral Small 3.2"]) assert.ok(!MODELS.some((m) => m.name === gone), gone);
  const retired = MODELS.filter((m) => m.status === "retired-elsewhere");
  assert.deepEqual(retired.map((m) => m.name), ["Llama 3.3 70B"]);
});

test("every reference price names its source and date", () => {
  for (const m of MODELS) {
    if (!m.reference) {
      assert.equal(m.spotIsIllustrative, true, m.name);
      continue;
    }
    assert.ok(m.reference.source.length > 0, m.name);
    assert.match(m.reference.checked, /^\d{4}-\d{2}-\d{2}$/, m.name);
    assert.equal(m.spotIsIllustrative, false, m.name);
    assert.equal(m.spot, blendedSpot(m.reference), m.name);
  }
});

test("observed list prices are copied exactly", () => {
  const glm = modelInfo("GLM-5.3").reference!;
  assert.deepEqual([glm.input, glm.cachedInput, glm.output], [1.26, null, 3.96]);
  const dsf = modelInfo("DeepSeek V4.1 Flash 1017").reference!;
  assert.deepEqual([dsf.input, dsf.cachedInput, dsf.output], [0.3, 0.006, 1.2]);
});

test("blended spot weights 3 input tokens to 1 output token", () => {
  assert.equal(blendedSpot({ input: 1.26, output: 3.96 }), 1.935);
  assert.equal(blendedSpot({ input: 2, output: 10 }), 4);
});

test("codes are unique so claim symbols never collide", () => {
  const codes = MODELS.map((m) => m.code);
  assert.equal(new Set(codes).size, codes.length);
});

test("chain models outside the catalogue get a colour and no invented price source", () => {
  registerModels(["cusp-stub/llama-3.1-8b-instruct"]);
  const m = modelInfo("cusp-stub/llama-3.1-8b-instruct");
  assert.equal(m.reference, null);
  assert.equal(m.spotIsIllustrative, true);
  assert.ok(isStubModel(m.name));
  assert.ok(!isStubModel("GLM-5.3"));
});
