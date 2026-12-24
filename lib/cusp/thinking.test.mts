/** Thinking models in the app chat: an answer cut off while thinking is noticed, and resuming it keeps the reasoning. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ChatAssembler } from "./stream.ts";
import { canTurnOffThinking, cutOffWhileThinking, resumeMessages, thinkingOff } from "./thinking.ts";

const finished = (a: ChatAssembler, maxTokens: number | null) => ({ text: a.text, thinking: a.thinking, finishReason: a.finishReason, completionTokens: a.usage?.completion_tokens ?? null, maxTokens });

test("thinking: the owner's case (512 output tokens, all reasoning) is cut off while thinking", () => {
  const a = new ChatAssembler();
  a.push({ choices: [{ delta: { reasoning_content: "Okay, the user asks what a signed receipt proves. Let me think" } }] });
  a.push({ choices: [{ delta: {}, finish_reason: "length" }], usage: { prompt_tokens: 23, completion_tokens: 512, total_tokens: 535 } });
  assert.equal(a.text, "");
  assert.equal(cutOffWhileThinking(finished(a, 512)), true);
  // No finish reason from the engine: the token count at the limit says the same.
  const b = new ChatAssembler();
  b.push({ choices: [{ delta: { reasoning: "thinking" } }], usage: { prompt_tokens: 23, completion_tokens: 512, total_tokens: 535 } });
  assert.equal(cutOffWhileThinking(finished(b, 512)), true);
});

test("thinking: an answer with text, or an empty answer with no reasoning, is not cut off while thinking", () => {
  const a = new ChatAssembler();
  a.push({ choices: [{ delta: { reasoning_content: "short thought" } }] });
  a.push({ choices: [{ delta: { content: "A receipt proves who answered." }, finish_reason: "length" }] });
  assert.equal(cutOffWhileThinking(finished(a, 512)), false);
  const b = new ChatAssembler();
  b.push({ choices: [{ delta: {}, finish_reason: "length" }] });
  assert.equal(cutOffWhileThinking(finished(b, 512)), false);
  const c = new ChatAssembler();
  c.push({ choices: [{ delta: { reasoning_content: "done thinking" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 40, total_tokens: 45 } });
  assert.equal(cutOffWhileThinking(finished(c, 4096)), false);
});

test("thinking: only Qwen3 has a switch, and resuming carries the reasoning as plain text", () => {
  assert.equal(canTurnOffThinking("qwen/qwen3-8b"), true);
  assert.equal(canTurnOffThinking("qwen/qwen3-4b"), true);
  assert.equal(canTurnOffThinking("openai/gpt-oss-20b"), false);
  assert.equal(canTurnOffThinking("google/gemma-4-26b-a4b-it"), false);
  assert.equal(canTurnOffThinking("cusp/auto"), false);
  const history = [
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
  ];
  const m = resumeMessages(history, "What does a receipt prove?", "  Let me think about receipts.  ", "qwen/qwen3-8b");
  assert.deepEqual(m.slice(0, 2), history);
  assert.deepEqual(m[2], { role: "user", content: "What does a receipt prove?" });
  assert.equal(m[3]!.role, "assistant");
  assert.match(m[3]!.content, /Let me think about receipts\.$/);
  assert.deepEqual(m[4], { role: "user", content: "Continue from that reasoning and give the final answer now.\n\n/no_think" });
  const g = resumeMessages([], "q", "t", "openai/gpt-oss-20b");
  assert.equal(g[2]!.content, "Continue from that reasoning and give the final answer now.", "no switch for a model without one");
  // The same rule as the gateway's reasoning: { effort: "none" }: the last user message ends with the switch.
  assert.deepEqual(thinkingOff([{ role: "user", content: "hey" }], "qwen/qwen3-8b"), [{ role: "user", content: "hey\n\n/no_think" }]);
  assert.deepEqual(thinkingOff([{ role: "user", content: "hey" }], "google/gemma-4-26b-a4b-it"), [{ role: "user", content: "hey" }]);
});
