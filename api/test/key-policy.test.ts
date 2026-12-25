/** Spending rules on an API key (src/keys/policy.ts): allowed models, price limit, backup model, usage headers. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG, findModel } from "../src/catalog/models";
import { prepareChat } from "../src/chat/prepare";
import { ApiError } from "../src/errors";
import { catalogFor, checkModels, columnsOf, keyBody, keyHeaders, leftMicro, policyOf, policyView, priceError, withKeyPrice, type KeyPolicy } from "../src/keys/policy";
import { askedModels, firstChoices, maxOutputOf, planModels } from "../src/routing/models";
import type { Endpoint } from "../src/routing/route";

const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
const QWEN8 = "qwen/qwen3-8b";
const QWEN4 = "qwen/qwen3-4b";
const OSS = "openai/gpt-oss-20b";
const GEMMA = "google/gemma-4-26b-a4b-it";
const NONE: KeyPolicy = { dailyCapMicro: null, totalCapMicro: null, allowedModels: null, maxPrice: null, backupModel: null };

function ep(model: string, priceIn: bigint, priceOut: bigint): Endpoint {
  return { provider: `P-${model}`, signer: `S-${model}`, name: `n-${model}`, operator: "cusp", model, manifestRoot: "r", quantization: "bf16", contextLength: 32768, maxOutput: 4096, supports: { tools: true, json: true, reasoning: false }, price: { priceIn, priceOut, priceCached: priceIn }, offerVersion: 1, status: "active", tier: "signed", scoreBps: 5000, capacity: 8, inflight: 0, ttftP50Ms: 200, tpsP50: 40 };
}
const live = [ep(QWEN8, 50_000n, 200_000n), ep(OSS, 50_000n, 200_000n), ep(GEMMA, 100_000n, 300_000n)];

/** The chat route's planning steps for a key with `rules`. */
function plan(rules: Partial<KeyPolicy>, body: Record<string, unknown>, endpoints = live) {
  const p = { ...NONE, ...rules };
  const raw = { messages: [{ role: "user", content: "hi" }], ...body };
  const asked = askedModels(raw);
  checkModels(p, asked);
  const prep = prepareChat(raw, findModel(asked.asked[0]!) ?? CATALOG[0]!, 7, maxOutputOf(asked.asked));
  const run = (max: KeyPolicy["maxPrice"]) => planModels({ asked, prep: { ...prep, prefs: withKeyPrice(prep.prefs, max) }, endpoints, fees, catalog: catalogFor(p), backup: p.backupModel });
  const { choices } = run(p.maxPrice);
  return { ids: choices.map((c) => c.model.id), choices, lifted: run(null).choices };
}

test("a key's rules are read, stored and shown under the same names; a PATCH touches only what it sends", () => {
  const body = keyBody.parse({ daily_cap_micro: "500000", total_cap_micro: "5000000", allowed_models: ["qwen3-8b", QWEN8, GEMMA], max_price: { prompt: "0.2", completion: 0.5 }, backup_model: "gemma-4-26b-a4b-it" });
  const row = columnsOf(body);
  const p = policyOf({ daily_cap_micro: null, total_cap_micro: null, allowed_models: null, max_price: null, backup_model: null, ...row });
  assert.deepEqual(policyView(p), { daily_cap_micro: "500000", total_cap_micro: "5000000", allowed_models: [QWEN8, GEMMA], max_price: { prompt: 0.2, completion: 0.5 }, backup_model: GEMMA, request_cap_micro: null, allowed_providers: null, min_tier: null, rate_limit_per_min: null, expires_at: null, approval_above_micro: null, paused: false, paused_at: null });
  assert.deepEqual(columnsOf(keyBody.parse({ max_price: null, allowed_models: null })), { max_price: null, allowed_models: null });
  assert.deepEqual(columnsOf(keyBody.parse({ max_price: { prompt: null } })), { max_price: null }, "an empty limit is no limit");
  assert.deepEqual(columnsOf(keyBody.parse({ name: "x" })), {});
  for (const bad of [{ allowed_models: [] }, { allowed_models: ["qwen/nope"] }, { allowed_models: ["cusp/auto"] }, { backup_model: "nope" }, { max_price: { prompt: -1 } }, { max_price: { input: 1 } }, { daily_cap_micro: "1.5" }, { total_cap_micro: 5 }])
    assert.equal(keyBody.safeParse(bad).success, false, JSON.stringify(bad));
});

test("allowed models: naming another is refused, cusp/auto and fallback stay inside the list", () => {
  assert.throws(() => plan({ allowedModels: [QWEN8] }, { model: GEMMA }), (e) => e instanceof ApiError && e.status === 403 && e.code === "model_not_allowed" && e.message.includes(QWEN8) && e.extra.rule === "allowed_models");
  assert.throws(() => plan({ allowedModels: [QWEN8] }, { model: QWEN8, models: [GEMMA] }), (e) => e instanceof ApiError && e.code === "model_not_allowed");
  assert.deepEqual(plan({ allowedModels: [QWEN8, OSS] }, { model: "cusp/auto" }).ids.sort(), [OSS, QWEN8]);
  assert.deepEqual(plan({ allowedModels: [QWEN4, OSS] }, { model: QWEN4 }).ids, [OSS], "offline: another allowed model answers");
  assert.deepEqual(plan({ allowedModels: [QWEN8], backupModel: GEMMA }, { model: GEMMA }).ids, [GEMMA], "the backup may be asked for by name");
});

test("a community model: allowed by its id, never a backup, and nothing stands in for it, not even the key's backup", () => {
  assert.deepEqual(keyBody.parse({ allowed_models: ["Ada/Tiny-27b", "qwen3-8b"] }).allowed_models, ["ada/tiny-27b", QWEN8]);
  assert.equal(keyBody.safeParse({ backup_model: "ada/tiny-27b" }).success, false);
  const mine = { ...findModel(QWEN8)!, id: "ada/tiny-27b", family: "ada/tiny-27b", community: { tps: 4, ttftMs: 900 } };
  const catalog = [...CATALOG, mine];
  const ids = (rules: Partial<KeyPolicy>, model: string, endpoints: Endpoint[]) => {
    const p = { ...NONE, ...rules };
    const raw = { messages: [{ role: "user", content: "hi" }], model };
    const asked = askedModels(raw, (id) => catalog.find((m) => m.id === id) ?? findModel(id));
    checkModels(p, asked);
    return planModels({ asked, prep: prepareChat(raw, mine, 7, 4096), endpoints, fees, catalog: catalogFor(p, catalog), backup: p.backupModel }).choices.map((c) => c.model.id);
  };
  const up = [...live, ep(mine.id, 50_000n, 200_000n)];
  assert.deepEqual(ids({ allowedModels: [mine.id] }, mine.id, up), [mine.id]);
  assert.deepEqual(ids({ backupModel: OSS }, mine.id, live), []);
  assert.throws(() => ids({ allowedModels: [QWEN8] }, mine.id, up), (e) => e instanceof ApiError && e.code === "model_not_allowed");
  assert.ok(!ids({ allowedModels: [mine.id, QWEN8] }, "cusp/auto", up).includes(mine.id));
});

test("the backup model is the only fallback, for a model that is offline or over the price limit", () => {
  assert.deepEqual(plan({ backupModel: OSS }, { model: QWEN4 }).ids, [OSS]);
  assert.deepEqual(plan({ backupModel: OSS }, { model: GEMMA }).ids, [GEMMA, OSS]);
  assert.deepEqual(plan({ backupModel: OSS, maxPrice: { completion: 0.25 } }, { model: GEMMA }).ids, [OSS]);
  assert.deepEqual(plan({ backupModel: OSS }, { model: OSS }).ids, [OSS]);
  assert.deepEqual(plan({ backupModel: OSS }, { model: QWEN4, fallbacks: false }).ids, [], "a request can still opt out");
  const many = plan({ backupModel: GEMMA }, { models: [QWEN8, OSS] }).choices;
  assert.deepEqual(firstChoices(many, 2, GEMMA).map((c) => c.model.id), [QWEN8, GEMMA], "the backup keeps its place when only some are tried");
  assert.deepEqual(firstChoices(many, 2).map((c) => c.model.id), [QWEN8, OSS]);
});

test("the price limit: the lower of the key's and the request's binds, fees included, and the refusal names the cheapest", () => {
  assert.deepEqual(withKeyPrice({ sort: "price", max_price: { prompt: 0.01, completion: 9 } }, { prompt: 1, completion: 0.5 }), { sort: "price", max_price: { prompt: 0.01, completion: 0.5 } });
  assert.deepEqual(withKeyPrice(undefined, { completion: 0.5 }), { max_price: { completion: 0.5 } });
  assert.equal(withKeyPrice(undefined, null), undefined);
  // 0.2 for the provider is 0.206 for the buyer.
  assert.deepEqual(plan({ maxPrice: { completion: 0.2 } }, { model: QWEN8 }).ids, []);
  assert.ok(plan({ maxPrice: { completion: 0.206 } }, { model: QWEN8 }).ids.includes(QWEN8));
  const r = plan({ maxPrice: { completion: 0.2 } }, { model: GEMMA });
  const e = priceError({ completion: 0.2 }, r.lifted, fees);
  assert.deepEqual([e.status, e.type, e.code], [403, "permission_error", "price_above_key_limit"]);
  assert.deepEqual((e.extra.cheapest as { prompt: number; completion: number }).completion, 0.206);
  assert.match(e.message, /\$0\.2 output per 1M tokens/);
});

test("usage headers: only the caps a key has; a stream counts its hold, a finished answer its cost", () => {
  const p = { ...NONE, dailyCapMicro: "1000", totalCapMicro: "5000" };
  const spend = { todayMicro: "100", totalMicro: "2000", heldMicro: "300" };
  assert.deepEqual(keyHeaders(p, spend, "300", null), { "cusp-key-daily-cap-micro": "1000", "cusp-key-daily-left-micro": "600", "cusp-key-total-cap-micro": "5000", "cusp-key-total-left-micro": "2700" });
  assert.equal(keyHeaders(p, spend, "300", "20")["cusp-key-daily-left-micro"], "880");
  assert.deepEqual(keyHeaders(NONE, spend, "300", "20"), {});
  assert.equal(leftMicro("10", "25"), "0");
});
