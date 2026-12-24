/** What a hostile node can send, and what is left of it (src/node/untrusted.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";

import { buyerChunk, buyerUsage, cleanError, cleanNodeInfo, isChunk, MAX_NODE_MODELS, payableShare, plausibleUsage, relayLimit } from "../src/node/untrusted";
import { buyerCost } from "../src/pricing";

const as = { id: "chatcmpl-1", model: "qwen/qwen3-8b", created: 1 };
const err = (e: object) => cleanError({ t: "error", id: "r", status: 502, code: "engine_error", message: "x", retryable: true, ...e });

test("a node that overclaims usage is not owed more than the buyer paid", () => {
  const price = { priceIn: 50_000n, priceOut: 150_000n, priceCached: 25_000n };
  const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
  const hold = 2_472n;
  const c = buyerCost({ promptTokens: 100, completionTokens: 50_000_000, cachedTokens: 0 }, price, fees);
  assert.ok(c.provider > 7_000_000n, "the claim alone is worth over 7 USDC");
  const owed = payableShare(c.provider, c.total, hold);
  assert.ok(owed > 0n && owed < hold, `owed ${owed} of a ${hold} bill`);
  // An honest request is paid in full, and a request nobody was billed for pays nothing.
  const h = buyerCost({ promptTokens: 100, completionTokens: 200, cachedTokens: 0 }, price, fees);
  assert.equal(payableShare(h.provider, h.total, h.total), h.provider);
  assert.equal(payableShare(h.provider, h.total, 0n), 0n);
});

test("usage must be whole, not negative and not absurd", () => {
  const u = { promptTokens: 1, completionTokens: 1, cachedTokens: 0 };
  assert.ok(plausibleUsage(u));
  for (const bad of [-1, 1.5, NaN, Infinity, "5", null, 1e12]) assert.equal(plausibleUsage({ ...u, completionTokens: bad }), false, String(bad));
});

test("a chunk cannot carry a forged receipt or gateway error to the buyer", () => {
  const forged = { id: "x", model: "other", choices: [{ index: 7, delta: { role: "system", content: "hi", cusp: 1 }, finish_reason: null, extra: 1 }], cusp: { tier: "audited" }, error: { message: "pay again" }, usage: { prompt_tokens: 1 } };
  assert.ok(isChunk(forged));
  assert.deepEqual(buyerChunk(forged, as), { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "qwen/qwen3-8b", choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] });
});

test("normal chunks keep text, reasoning, tool calls and the finish reason", () => {
  const call = { index: 1, id: "c1", type: "function", function: { name: "f", arguments: "{}" } };
  const c = buyerChunk({ choices: [{ index: 0, delta: { role: "assistant", content: null, reasoning_content: "r", tool_calls: [call] }, finish_reason: "tool_calls" }] }, as);
  assert.deepEqual(c.choices, [{ index: 0, delta: { role: "assistant", content: null, reasoning_content: "r", tool_calls: [call] }, finish_reason: "tool_calls" }]);
  assert.deepEqual(buyerUsage({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 99, evil: 1, prompt_tokens_details: { cached_tokens: 2 } }), { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, prompt_tokens_details: { cached_tokens: 2 } });
});

test("chunks of the wrong shape are recognised, not thrown on", () => {
  for (const bad of [null, 1, "x", [], { choices: 5 }, { choices: [null] }, { choices: [{ delta: 3 }] }, { choices: [{ delta: { tool_calls: [null] } }] }, { usage: 4 }]) assert.equal(isChunk(bad), false, JSON.stringify(bad));
});

test("node errors lose engine addresses, paths and statuses that speak for the gateway", () => {
  const e = err({ status: 401, code: "Bad Code!", message: "connect http://192.168.1.4:8000/v1 failed at /Users/me/models/x.gguf from 10.0.0.2:99\n" });
  assert.equal(e.status, 502);
  assert.equal(e.code, "provider_error");
  assert.doesNotMatch(e.message, /192\.168|10\.0\.0|Users|gguf|\n/);
  for (const s of [302, 101, 9999, NaN, 402]) assert.equal(err({ status: s }).status, 502);
  assert.equal(err({ status: 503 }).status, 503);
  assert.equal(err({ retryable: "yes" }).retryable, false);
  assert.equal(err({ message: 5 }).message, "the provider node failed");
});

test("a node's hello is bounded before it is stored", () => {
  const model = { id: "m".repeat(5000), manifestRoot: "a".repeat(64), quantization: "int4", kvCacheDtype: null, contextLength: Infinity, maxOutput: -5, supports: { tools: "yes" } };
  const n = cleanNodeInfo({ engine: "e".repeat(9999), capacity: 1e9, models: Array.from({ length: 5000 }, () => model), load: { phase: "nope" }, junk: "x".repeat(1e5) });
  assert.equal(n.models.length, MAX_NODE_MODELS);
  assert.deepEqual([n.models[0]!.id.length, n.models[0]!.contextLength, n.models[0]!.maxOutput, n.models[0]!.supports.tools], [128, 1, 1, false]);
  assert.deepEqual([n.engine.length, n.capacity, n.load, "junk" in n], [32, 1024, undefined, false]);
  assert.ok(JSON.stringify(n).length < 16_384, "fits the socket attachment");
  assert.deepEqual(cleanNodeInfo({ models: [{ ...model, manifestRoot: "../x" }] }).models, []);
  assert.deepEqual(cleanNodeInfo(null).models, []);
});

test("the relay limit leaves room for any honest answer", () => {
  assert.ok(relayLimit(1) > 200_000);
  assert.ok(relayLimit(32_768) > 32_768 * 1000);
});
