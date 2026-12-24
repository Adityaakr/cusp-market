/** Thinking off (docs/spec.md section 9): the gateway appends Qwen3's switch, per model, and a buyer rebuilds the same hash. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { hashedRequestFor } from "@cusp/sdk/response";
import { requestHashV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import { NO_THINK, withThinkingOff } from "@cusp/sdk/thinking";

import { findModel } from "../src/catalog/models";
import { prepareChat, retarget } from "../src/chat/prepare";

const qwen = findModel("qwen/qwen3-8b")!;
const gemma = findModel("google/gemma-4-26b-a4b-it")!;
const hello = [{ role: "user", content: "Say hello in five words." }];
const last = (m: unknown[]) => (m[m.length - 1] as { content: unknown }).content;

test("thinking: every way of asking turns Qwen3's thinking off; the default and other efforts leave it on", () => {
  for (const off of [{ reasoning: { effort: "none" } }, { reasoning: { effort: "minimal" } }, { reasoning: { enabled: false } }, { reasoning_effort: "none" }, { chat_template_kwargs: { enable_thinking: false } }]) {
    const p = prepareChat({ messages: hello, ...off }, qwen, 1);
    assert.equal(last(p.hashed.messages as unknown[]), `Say hello in five words.\n\n${NO_THINK}`, JSON.stringify(off));
    assert.deepEqual(p.forward.messages, p.hashed.messages, "the node is sent what is hashed");
  }
  for (const on of [{}, { reasoning: { effort: "low" } }, { reasoning: { effort: "high" } }, { reasoning_effort: "medium" }, { chat_template_kwargs: { enable_thinking: true } }]) {
    assert.deepEqual(prepareChat({ messages: hello, ...on }, qwen, 1).hashed.messages, hello, JSON.stringify(on));
  }
  assert.throws(() => prepareChat({ messages: hello, reasoning: { effort: "off" } }, qwen, 1), /reasoning\.effort must be/);
});

test("thinking: a model without a switch gets the buyer's messages, also on fallback; back to Qwen3 the switch returns", () => {
  const p = prepareChat({ messages: hello, reasoning: { effort: "none" } }, qwen, 1);
  const g = retarget(p, gemma)!;
  assert.deepEqual(g.hashed.messages, hello);
  assert.deepEqual(g.forward.messages, hello);
  assert.equal(last(retarget(g, qwen)!.hashed.messages as unknown[]), `Say hello in five words.\n\n${NO_THINK}`);
  assert.deepEqual(prepareChat({ messages: hello, reasoning: { effort: "none" } }, gemma, 1).hashed.messages, hello);
});

test("thinking: the buyer's SDK rebuilds the request hash the node signed, switch included", () => {
  const body = { model: "qwen/qwen3-8b", messages: [{ role: "system", content: "Be brief." }, ...hello], reasoning: { effort: "none" as const } };
  const p = prepareChat(body, qwen, 7);
  const receipt = { sampling: { max_tokens: p.hashed.max_tokens, temperature: null, top_p: null, top_k: null, seed: 7 } } as unknown as ReceiptV1;
  assert.equal(requestHashV1(hashedRequestFor(body, receipt)), requestHashV1(p.hashed));
  // Without the rule the buyer's hash would differ.
  assert.notEqual(requestHashV1({ ...hashedRequestFor(body, receipt), messages: body.messages }), requestHashV1(p.hashed));
  // Answered by a model without a switch: the buyer's own messages.
  const g = retarget(p, gemma)!;
  const gr = { sampling: { ...receipt.sampling, max_tokens: g.hashed.max_tokens } } as unknown as ReceiptV1;
  assert.equal(requestHashV1(hashedRequestFor(body, gr, gemma.id)), requestHashV1({ ...g.hashed, seed: 7 }));
});

test("thinking: array content gets a text part, and the switch is never added twice", () => {
  const parts = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
  assert.deepEqual(last(withThinkingOff(parts)), [{ type: "text", text: "hi" }, { type: "text", text: NO_THINK }]);
  const once = withThinkingOff(hello);
  assert.equal(withThinkingOff(once), once);
  assert.deepEqual(withThinkingOff([{ role: "system", content: "x" }]), [{ role: "system", content: "x" }]);
});
