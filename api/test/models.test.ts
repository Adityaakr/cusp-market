/** Model routing (docs/spec.md section 10, "Model fallback"): `models`, `cusp/auto`, the default fallback, opt-outs. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG, findModel } from "../src/catalog/models";
import { prepareChat } from "../src/chat/prepare";
import { ApiError } from "../src/errors";
import { askedModels, AUTO_MODEL, fallbackReason, maxOutputOf, planModels } from "../src/routing/models";
import { effectiveMaxTokens, routeEndpoints, type Endpoint } from "../src/routing/route";

const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
const QWEN8 = "qwen/qwen3-8b";
const QWEN4 = "qwen/qwen3-4b";
const OSS = "openai/gpt-oss-20b";
const GEMMA = "google/gemma-4-26b-a4b-it";

const price = (i: bigint, o: bigint) => ({ priceIn: i, priceOut: o, priceCached: i });
function ep(model: string, over: Partial<Endpoint> = {}): Endpoint {
  return {
    provider: `P-${model}`,
    signer: `S-${model}`,
    name: `n-${model}`,
    operator: "cusp",
    model,
    manifestRoot: "r",
    quantization: "bf16",
    contextLength: 32768,
    maxOutput: 4096,
    supports: { tools: true, json: true, reasoning: false },
    price: price(50_000n, 150_000n),
    offerVersion: 1,
    status: "active",
    tier: "signed",
    scoreBps: 5000,
    capacity: 8,
    inflight: 0,
    ttftP50Ms: 200,
    tpsP50: 40,
    ...over,
  };
}
/** What api.cusp.fi serves with no Mac online: the Workers AI house node's two models. */
const cloud = [ep(OSS, { price: price(50_000n, 200_000n), supports: { tools: false, json: false, reasoning: true } }), ep(GEMMA, { price: price(100_000n, 300_000n) })];

function plan(body: Record<string, unknown>, endpoints: Endpoint[]) {
  const raw = { messages: [{ role: "user", content: "hi" }], ...body };
  const asked = askedModels(raw);
  const prep = prepareChat(raw, findModel(asked.asked[0]!) ?? CATALOG[0]!, 7, maxOutputOf(asked.asked));
  const p = planModels({ asked, prep, endpoints, fees });
  return { ...p, ids: p.choices.map((c) => c.model.id) };
}
const refuses = (body: Record<string, unknown>, status: number, code: string) =>
  assert.throws(() => askedModels(body), (e) => e instanceof ApiError && e.status === status && e.code === code, JSON.stringify(body));

test("model and models are read in order, without repeats; a typo is an error, not another model's answer", () => {
  assert.deepEqual(askedModels({ model: "qwen3-8b", models: [QWEN8, OSS, "cusp/auto"] }), { asked: [QWEN8, OSS, AUTO_MODEL], fallbacks: true });
  assert.deepEqual(askedModels({ models: [OSS, GEMMA], route: "fallback" }).asked, [OSS, GEMMA], "models alone is enough");
  assert.deepEqual(askedModels({ model: QWEN8, models: null, fallbacks: null }), { asked: [QWEN8], fallbacks: true });
  refuses({}, 400, "missing_model");
  refuses({ models: [] }, 400, "missing_model");
  refuses({ model: 5 }, 400, "missing_model");
  refuses({ model: QWEN8, models: "x" }, 400, "invalid_models");
  refuses({ model: QWEN8, models: Array(10).fill(OSS) }, 400, "invalid_models");
  refuses({ model: QWEN8, fallbacks: "no" }, 400, "invalid_parameter");
  refuses({ model: "qwen/qwen3-8bb" }, 404, "model_not_found");
  refuses({ model: QWEN8, models: ["nope/nope"] }, 404, "model_not_found");
});

test("both opt-outs turn off the default fallback, and only that", () => {
  assert.equal(askedModels({ model: QWEN8, fallbacks: false }).fallbacks, false);
  assert.equal(askedModels({ model: QWEN8, provider: { allow_fallbacks: false } }).fallbacks, false);
  assert.deepEqual(plan({ model: QWEN8, fallbacks: false }, cloud).ids, []);
  assert.deepEqual(plan({ model: QWEN8, provider: { allow_fallbacks: false } }, cloud).ids, []);
  assert.deepEqual(plan({ model: QWEN8, models: [GEMMA], fallbacks: false }, cloud).ids, [GEMMA], "a model the buyer named is not a default fallback");
});

test("a live model is tried first; the others stand by in case its providers fail", () => {
  const p = plan({ model: QWEN8 }, [ep(QWEN8), ...cloud]);
  assert.equal(p.ids[0], QWEN8);
  assert.equal(p.ids.length, 3);
  assert.equal(p.skipped.has(QWEN8), false);
});

test("with no live provider, the same family comes first, then the same size class, then the best of the rest", () => {
  assert.equal(plan({ model: QWEN8 }, [ep(QWEN4), ...cloud]).ids[0], QWEN4);
  assert.equal(plan({ model: OSS }, [ep(QWEN8), cloud[1]!]).ids[0], GEMMA, "21B and 26B are one size class; 8B is not");
  const p = plan({ model: QWEN8 }, cloud);
  assert.deepEqual([...p.ids].sort(), [GEMMA, OSS].sort());
  assert.equal(fallbackReason(QWEN8, p.skipped), "qwen/qwen3-8b has no live provider right now");
});

test("models are tried in the buyer's order before any default fallback", () => {
  assert.deepEqual(plan({ model: QWEN8, models: [GEMMA, OSS] }, cloud).ids, [GEMMA, OSS]);
  assert.deepEqual(plan({ models: [QWEN8, QWEN4, GEMMA] }, cloud).ids, [GEMMA, OSS]);
  assert.deepEqual(plan({ models: [QWEN8, AUTO_MODEL, GEMMA] }, cloud).ids, [OSS, GEMMA], "auto ranks what is not named; a named model keeps its place");
});

test("cusp/auto picks a model that can take the request", () => {
  const tools = [{ type: "function", function: { name: "f" } }];
  assert.deepEqual(plan({ model: AUTO_MODEL }, cloud).ids[0], OSS, "best reputation and size for the price");
  assert.deepEqual(plan({ model: AUTO_MODEL, tools }, cloud).ids, [GEMMA], "gpt-oss on Workers AI has no tools");
  assert.deepEqual(plan({ model: AUTO_MODEL, response_format: { type: "json_object" } }, cloud).ids, [GEMMA]);
  assert.equal(plan({ model: AUTO_MODEL, max_tokens: 64 }, cloud).ids[0], GEMMA, "a thinking model could spend 64 tokens before its first word");
  assert.equal(plan({ model: AUTO_MODEL, max_tokens: 64, provider: { sort: "price" } }, cloud).ids[0], OSS, "sort is the buyer's own rule");
  const long = [ep(QWEN8, { contextLength: 4096 }), cloud[1]!];
  assert.deepEqual(plan({ model: AUTO_MODEL, messages: [{ role: "user", content: "x".repeat(30_000) }] }, long).ids, [GEMMA], "the prompt must fit");
  assert.equal(plan({ model: AUTO_MODEL }, [ep(OSS, { inflight: 8 }), ep(GEMMA)]).ids[0], GEMMA, "a full model is a last resort");
});

test("the buyer's provider rules hold for every model", () => {
  assert.deepEqual(plan({ model: QWEN8, provider: { max_price: { completion: 0.25 } } }, cloud).ids, [OSS]);
  assert.deepEqual(plan({ model: QWEN8, provider: { only: ["someone-else"] } }, cloud).ids, []);
});

test("max_tokens: refused only above every named model's limit; a fallback that cannot output it is skipped", () => {
  assert.throws(() => plan({ model: QWEN8, max_tokens: 20_000 }, cloud), (e) => e instanceof ApiError && e.status === 400);
  assert.equal(maxOutputOf([QWEN8, GEMMA]), 32768);
  const big = [ep(QWEN8, { maxOutput: 16384 }), ep(GEMMA, { maxOutput: 32768, contextLength: 262_144 })];
  const p = plan({ models: [QWEN8, GEMMA], max_tokens: 20_000 }, big);
  assert.deepEqual(p.ids, [GEMMA]);
  assert.match(p.skipped.get(QWEN8)!, /max_tokens is above its 16384/);
});

test("each model gets the request under its own id, so the receipt names the model that ran", () => {
  const p = plan({ model: QWEN8 }, cloud);
  for (const c of p.choices) {
    assert.equal(c.prep.hashed.model, c.model.id);
    assert.equal(c.prep.forward.model, c.model.id);
    assert.equal(c.prep.hashed.max_tokens, Math.min(c.model.defaultMaxTokens, c.model.maxOutput));
    assert.equal(c.prep.hashed.seed, 7);
  }
});

test("a node with a 4,096-token context answers a short prompt when max_tokens is not set", () => {
  // api.cusp.fi, 2026-12-24: a live qwen3-8b node was dropped ("1 context") because the default of 4,096 left no room.
  const small = ep(QWEN8, { contextLength: 4096, maxOutput: 4096 });
  const p = plan({ model: QWEN8 }, [small]);
  assert.deepEqual(p.ids, [QWEN8]);
  const { prep } = p.choices[0]!;
  const mt = effectiveMaxTokens(prep.needs, small);
  assert.ok(mt < 4096 && mt + prep.promptEstimate <= 4096, `${mt} + ${prep.promptEstimate}`);
  // An explicit max_tokens is the buyer's: it is never cut, so the node is skipped.
  assert.deepEqual(plan({ model: QWEN8, max_tokens: 4096 }, [small]).ids, []);
  // A prompt that leaves less than a useful answer still does not fit.
  const full = { tools: false, json: false, maxTokens: 4096, maxTokensDefault: true, contextNeeded: 4000 + 4096, promptTokens: 4000 };
  assert.equal(routeEndpoints([small], undefined, full, fees).dropped.context, 1);
});
