/**
 * Offline checks of every agent surface against an in-process fake gateway (test/fake-gateway.ts): the buyer, the
 * Solana Agent Kit plugin registered on a real SolanaAgentKit (actions run through Agent Kit's own executeAction),
 * the MCP server driven by the MCP SDK client over an in-memory transport, and the pay.sh house buyer over HTTP.
 * test/live.test.ts runs the same surfaces against a real api/ (scripts/agents-e2e.sh).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { CuspApi } from "@cusp/sdk/api";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair } from "@solana/web3.js";
import { createVercelAITools, executeAction, KeypairWallet, SolanaAgentKit } from "solana-agent-kit";

import { createCuspPlugin } from "../src/agent-kit/plugin";
import { CuspBuyer } from "../src/buyer";
import { createCuspMcpServer } from "../src/mcp/server";
import { startHouseBuyer } from "../src/pay/house-buyer";
import { fakeGateway, KEY, MANIFEST, PROVIDER } from "./fake-gateway";

const RPC = "http://127.0.0.1:1"; // never reached: nothing here sends a transaction
const BASE = "http://gw.test";
const ask = [{ role: "user" as const, content: "Name one prime." }];

test("buyer: models, endpoints and a chat whose receipt checks out", async () => {
  const g = fakeGateway();
  const b = new CuspBuyer({ baseUrl: BASE, apiKey: KEY, fetch: g.fetch });
  const [m] = await b.models();
  assert.deepEqual([m!.id, m!.endpoints, m!.price.prompt], ["qwen/qwen3-8b", 1, "0.0412"]);
  const [e] = await b.endpoints("qwen/qwen3-8b");
  assert.deepEqual([e!.name, e!.tier, e!.scoreBps], ["cusp-house", "signed", 9100]);
  const r = await b.chat({ model: "qwen/qwen3-8b", messages: ask, maxTokens: 64 });
  assert.equal(r.text, "Seven.");
  assert.equal(r.receiptOk, true, r.failedChecks.join(","));
  assert.deepEqual([r.provider, r.manifestRoot, r.tier, r.costMicro, r.spentMicro], [PROVIDER, MANIFEST, "signed", "31", "31"]);
  assert.equal((g.calls.at(-1)!.body as { max_tokens: number }).max_tokens, 64);
});

test("buyer: a receipt for another answer is reported, not hidden", async () => {
  const b = new CuspBuyer({ baseUrl: BASE, apiKey: KEY, fetch: fakeGateway({ tamper: true }).fetch });
  const r = await b.chat({ model: "qwen/qwen3-8b", messages: ask });
  assert.equal(r.receiptOk, false);
  assert.deepEqual(r.failedChecks, ["response"]);
});

test("buyer: a wallet signs in for a key once, and spend limits apply before sending", async () => {
  const g = fakeGateway();
  const b = new CuspBuyer({ baseUrl: BASE, wallet: { seed: new Uint8Array(32).fill(5) }, fetch: g.fetch, maxTokensPerRequest: 100, budgetMicro: 40n });
  assert.equal(b.canSpend, true);
  await b.chat({ model: "qwen/qwen3-8b", messages: ask, maxTokens: 5000 });
  assert.equal((g.calls.at(-1)!.body as { max_tokens: number }).max_tokens, 100, "max_tokens capped");
  await b.chat({ model: "qwen/qwen3-8b", messages: ask });
  await assert.rejects(b.chat({ model: "qwen/qwen3-8b", messages: ask }), /budget reached/);
  assert.equal(g.signedIn.length, 1);
  assert.equal(g.calls.filter((c) => c.path === "/v1/keys").length, 1);
  assert.equal(new CuspBuyer({ baseUrl: BASE, fetch: g.fetch }).canSpend, false);
  await assert.rejects(new CuspBuyer({ baseUrl: BASE, fetch: g.fetch }).chat({ model: "qwen/qwen3-8b", messages: ask }), /no CUSP API key/);
});

test("buyer: chats made together cannot overrun the budget", async () => {
  const g = fakeGateway();
  const b = new CuspBuyer({ baseUrl: BASE, apiKey: KEY, fetch: g.fetch, budgetMicro: 40n });
  const r = await Promise.allSettled(Array.from({ length: 6 }, () => b.chat({ model: "qwen/qwen3-8b", messages: ask })));
  // 31 a chat: the second passes at 31 of 40, the third finds 62 spent.
  assert.deepEqual(r.map((x) => x.status), ["fulfilled", "fulfilled", "rejected", "rejected", "rejected", "rejected"]);
  assert.equal(b.spentMicro, 62n);
  assert.throws(() => CuspBuyer.fromEnv({ CUSP_API_KEY: KEY, CUSP_MAX_TOKENS: "lots" }), /positive whole number/);
});

function agentWith(g = fakeGateway()) {
  return new SolanaAgentKit(new KeypairWallet(Keypair.generate(), RPC), RPC, {}).use(createCuspPlugin({ baseUrl: BASE, fetch: g.fetch }));
}

test("Agent Kit: the plugin registers its methods and four actions, which convert to LLM tools", () => {
  const agent = agentWith();
  assert.deepEqual(agent.actions.map((a) => a.name), ["CUSP_LIST_MODELS", "CUSP_LIST_PROVIDERS", "CUSP_CHAT", "CUSP_GET_RECEIPT"]);
  for (const m of ["cuspModels", "cuspProviders", "cuspChat", "cuspReceipt", "cuspAccount"]) assert.equal(typeof (agent.methods as Record<string, unknown>)[m], "function", m);
  for (const a of agent.actions) for (const group of a.examples) for (const ex of group) assert.ok(a.schema.safeParse(ex.input).success, `${a.name} example`);
  const tools = Object.values(createVercelAITools(agent, agent.actions)) as { id?: string }[];
  assert.deepEqual(tools.map((t) => t.id), ["CUSP_LIST_MODELS", "CUSP_LIST_PROVIDERS", "CUSP_CHAT", "CUSP_GET_RECEIPT"]);
});

test("Agent Kit: the agent's own wallet signs in, and CUSP_CHAT returns a checked answer", async () => {
  const g = fakeGateway();
  const agent = agentWith(g);
  const chat = agent.actions.find((a) => a.name === "CUSP_CHAT")!;
  const r = (await executeAction(chat, agent, { model: "qwen/qwen3-8b", messages: ask, sort: "price" })) as Record<string, unknown>;
  assert.equal(r.status, "success", JSON.stringify(r));
  assert.equal(r.text, "Seven.");
  assert.equal(r.receiptOk, true);
  assert.deepEqual(g.signedIn, [agent.wallet.publicKey.toBase58()], "signed in with the agent's wallet, no transaction");
  assert.deepEqual((g.calls.find((c) => c.path === "/v1/chat/completions")!.body as { provider: unknown }).provider, { sort: "price" });
  const bad = await executeAction(chat, agent, { model: "m", messages: [] });
  assert.equal(bad.status, "error");
  const models = await (agent.methods as unknown as { cuspModels(a: unknown): Promise<{ id: string }[]> }).cuspModels(agent);
  assert.equal(models[0]!.id, "qwen/qwen3-8b");
});

async function mcp(buyer: CuspBuyer) {
  const server = createCuspMcpServer({ buyer, llmsTxt: "# CUSP" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);

test("MCP: read-only without a key; with one, cusp_chat returns a checked answer", async () => {
  const g = fakeGateway();
  const ro = await mcp(new CuspBuyer({ baseUrl: BASE, fetch: g.fetch }));
  assert.deepEqual((await ro.listTools()).tools.map((t) => t.name).sort(), ["cusp_endpoints", "cusp_models", "cusp_receipt"]);
  const c = await mcp(new CuspBuyer({ baseUrl: BASE, apiKey: KEY, fetch: g.fetch }));
  assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), ["cusp_account", "cusp_chat", "cusp_endpoints", "cusp_models", "cusp_receipt"]);
  assert.equal(text(await c.callTool({ name: "cusp_models", arguments: {} }))[0].id, "qwen/qwen3-8b");
  assert.equal(text(await c.callTool({ name: "cusp_endpoints", arguments: { model: "qwen/qwen3-8b" } }))[0].tier, "signed");
  const r = text(await c.callTool({ name: "cusp_chat", arguments: { model: "qwen/qwen3-8b", messages: ask, provider: { sort: "latency" } } }));
  assert.deepEqual([r.text, r.receiptOk, r.costMicro], ["Seven.", true, "31"]);
  assert.equal(text(await c.callTool({ name: "cusp_receipt", arguments: { requestId: r.requestId } })).id, r.requestId);
  assert.equal(text(await c.callTool({ name: "cusp_account", arguments: {} })).mode, "credits");
  const err = (await c.callTool({ name: "cusp_endpoints", arguments: { model: "nope" } })) as { isError?: boolean };
  assert.equal(err.isError, true);
  const res = await c.readResource({ uri: "cusp://llms.txt" });
  assert.equal((res.contents[0] as { text: string }).text, "# CUSP");
});

test("house buyer: relays checked answers with usage for pay to meter, refuses unchecked ones", async () => {
  const good = await startHouseBuyer({ api: new CuspApi({ baseUrl: BASE, apiKey: KEY, fetch: fakeGateway().fetch }), port: 0, log: () => {} });
  const bad = await startHouseBuyer({ api: new CuspApi({ baseUrl: BASE, apiKey: KEY, fetch: fakeGateway({ tamper: true }).fetch }), port: 0, log: () => {} });
  try {
    const post = (url: string, body: unknown) => fetch(`${url}/v1/chat/completions`, { method: "POST", body: JSON.stringify(body) });
    const r = await post(good.url, { model: "qwen/qwen3-8b", messages: ask });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-cusp-receipt-check"), "ok");
    const j = (await r.json()) as { usage: { completion_tokens: number }; cusp: { tier: string } };
    assert.deepEqual([j.usage.completion_tokens, j.cusp.tier], [2, "signed"]);
    assert.equal((await post(bad.url, { model: "qwen/qwen3-8b", messages: ask })).status, 502);
    assert.equal((await post(good.url, { model: "qwen/qwen3-8b", messages: ask, stream: true })).status, 400);
    assert.equal((await post(good.url, { model: "qwen/qwen3-8b", messages: ask, max_tokens: "x" })).status, 400);
    assert.equal((await post(good.url, { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "x".repeat(1024 * 1024) }] })).status, 413);
    // What a web page open on the same machine would send: a "simple" cross-site POST, which needs no preflight.
    const page = await fetch(`${good.url}/v1/chat/completions`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ model: "qwen/qwen3-8b", messages: ask }) });
    assert.equal(page.status, 403);
    assert.equal(((await (await fetch(`${good.url}/v1/models`)).json()) as { data: { id: string }[] }).data[0]!.id, "qwen/qwen3-8b");
  } finally {
    await good.close();
    await bad.close();
  }
});
