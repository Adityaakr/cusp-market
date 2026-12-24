import assert from "node:assert/strict";
import { test } from "node:test";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { builtinNode, normalizeEvent, sseEvents, upstreamBody, WORKERS_AI_MODELS } from "../src/house/workers-ai";
import { CATALOG, acceptedManifest } from "../src/catalog/models";
import type { Env } from "../src/env";

test("every adapter model is in the catalogue with an accepted manifest", () => {
  for (const [id, m] of Object.entries(WORKERS_AI_MODELS)) {
    const cat = CATALOG.find((c) => c.id === id);
    assert.ok(cat, id);
    assert.equal(acceptedManifest(cat, m.manifestRoot)?.quantization, m.quantization, id);
  }
});

test("upstream bodies keep only fields the upstream takes, always streaming", () => {
  const fwd = { model: "google/gemma-4-26b-a4b-it", messages: [{ role: "user", content: "hi" }], max_tokens: 10, seed: 3, tools: null, top_k: null, stream: true };
  const o = upstreamBody(WORKERS_AI_MODELS["google/gemma-4-26b-a4b-it"]!, fwd);
  assert.deepEqual(o, { messages: fwd.messages, max_tokens: 10, seed: 3, chat_template_kwargs: { enable_thinking: false }, stream: true, stream_options: { include_usage: true } });
  const l = upstreamBody(WORKERS_AI_MODELS["openai/gpt-oss-20b"]!, { ...fwd, top_k: 40, response_format: { type: "json_object" } });
  assert.deepEqual(l, { messages: fwd.messages, max_tokens: 10, top_k: 40, seed: 3, stream: true });
});

test("legacy events become OpenAI chunks; OpenAI chunks pass through", () => {
  assert.deepEqual(normalizeEvent({ response: "Hi" }), [{ choices: [{ index: 0, delta: { content: "Hi" } }] }]);
  assert.deepEqual(normalizeEvent({ response: "", usage: { prompt_tokens: 3, completion_tokens: 2 } }), [{ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } }]);
  const chunk = { choices: [{ index: 0, delta: { content: "x" } }] };
  assert.deepEqual(normalizeEvent(chunk), [chunk]);
  assert.deepEqual(normalizeEvent({ response: "" }), []);
});

test("sse parser handles split lines, keep-alives and [DONE]", async () => {
  const parts = ['data: {"response":"a"}\n\ndata: {"resp', 'onse":"b"}\n\n: keep-alive\n\ndata: [DONE]\n\n'];
  const stream = new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
  const out: unknown[] = [];
  for await (const e of sseEvents(stream)) out.push(e);
  assert.deepEqual(out, [{ response: "a" }, { response: "b" }]);
});

test("the built-in node needs the binding, the key and a matching house provider", () => {
  const seedHex = "11".repeat(32);
  const signer = publicKeyOf({ seed: Uint8Array.from(Buffer.from(seedHex, "hex")) });
  const offer = { priceIn: "1", priceOut: "2", priceCached: "1", version: 1 };
  const house = [{ provider: "P", name: "cusp-cloud", operator: "cusp", status: "active", signers: [signer], builtin: "workers-ai", offers: { "openai/gpt-oss-20b": offer } }];
  const env = { AI: {} as Ai, HOUSE_AI_KEY: seedHex, HOUSE_PROVIDERS: JSON.stringify(house) } as unknown as Env;
  const b = builtinNode(env);
  assert.equal(b?.signer, signer);
  assert.deepEqual(b?.node.models.map((m) => m.id), ["openai/gpt-oss-20b"]);
  assert.equal(builtinNode(env, "someone-else"), null);
  assert.equal(builtinNode({ ...env, AI: undefined } as Env), null);
  assert.equal(builtinNode({ ...env, HOUSE_PROVIDERS: JSON.stringify([{ ...house[0], builtin: undefined }]) } as Env), null);
});
