/** The framework examples' shared budget guard, offline: no gateway, a fetch that answers like one. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { budgetFetch, type Answer } from "../cusp";

const BASE = "http://gw.test";

function gateway(cost: string) {
  const sent: Record<string, unknown>[] = [];
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const id = `01REQ${sent.length}`;
    return Response.json({ id, choices: [] }, { headers: { "cusp-request-id": id, "cusp-cost-micro": cost, "cusp-model": "qwen/qwen3-8b", "cusp-provider": "P", "cusp-tier": "signed", "cusp-key-total-left-micro": "900" } });
  }) as typeof fetch;
  return { f, sent };
}

const chat = (f: typeof fetch, body: Record<string, unknown>) => f(`${BASE}/v1/chat/completions`, { method: "POST", body: JSON.stringify(body) });

test("budget guard: clamps max_tokens, turns Qwen3's thinking off, records each answer, refuses once the cap is spent", async () => {
  const g = gateway("60");
  const answers: Answer[] = [];
  const b = budgetFetch({ baseUrl: BASE, capMicro: 100n, maxTokens: 128, answers, base: g.f });
  await chat(b.fetch, { model: "qwen/qwen3-8b", messages: [], max_completion_tokens: 4096 });
  assert.equal(g.sent[0]!.max_tokens, 128);
  assert.equal(g.sent[0]!.max_completion_tokens, undefined);
  assert.deepEqual(g.sent[0]!.chat_template_kwargs, { enable_thinking: false });
  assert.deepEqual([answers[0]!.requestId, answers[0]!.costMicro, answers[0]!.budgetLeftMicro, answers[0]!.receiptUrl], ["01REQ1", "60", "900", `${BASE}/v1/generation?id=01REQ1`]);
  await chat(b.fetch, { model: "openai/gpt-oss-20b", messages: [], max_tokens: 16 });
  assert.equal(g.sent[1]!.max_tokens, 16, "a smaller ask stands");
  assert.equal(g.sent[1]!.chat_template_kwargs, undefined, "a model without a switch is sent as asked");
  assert.equal(b.spent(), 120n);
  await assert.rejects(chat(b.fetch, { model: "qwen/qwen3-8b", messages: [] }), /budget reached: spent 120 of 100/);
  assert.equal(g.sent.length, 2, "the refused request was never sent");
});

test("budget guard: requests other than chat pass untouched", async () => {
  let seen = "";
  const base = (async (url: string | URL | Request) => {
    seen = String(url);
    return Response.json({ data: [] });
  }) as typeof fetch;
  const b = budgetFetch({ baseUrl: BASE, capMicro: 0n, maxTokens: 1, answers: [], base });
  await b.fetch(`${BASE}/v1/models`);
  assert.equal(seen, `${BASE}/v1/models`);
});
