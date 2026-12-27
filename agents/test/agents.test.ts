/**
 * Offline checks of every agent surface against an in-process fake gateway (test/fake-gateway.ts): the buyer, the
 * Solana Agent Kit plugin registered on a real SolanaAgentKit (actions run through Agent Kit's own executeAction),
 * the MCP server driven by the MCP SDK client over an in-memory transport and over streamable HTTP (the gateway's
 * /mcp handler), x402 pay-per-request with a spend cap, and the pay.sh house buyer over HTTP.
 * test/live.test.ts runs the same surfaces against a real api/ (scripts/agents-e2e.sh).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CuspApi } from "@cusp/sdk/api";
import { bearerKey, handleMcpHttp } from "@cusp/sdk/mcp";
import { X402Client, X402SpendError } from "@cusp/sdk/x402";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair } from "@solana/web3.js";
import { createVercelAITools, executeAction, KeypairWallet, SolanaAgentKit } from "solana-agent-kit";

import { createCuspPlugin } from "../src/agent-kit/plugin";
import { CuspBuyer } from "../src/buyer";
import { createCuspMcpServer, x402SessionFromEnv } from "../src/mcp/server";
import { startHouseBuyer } from "../src/pay/house-buyer";
import { FileX402SessionStore } from "../src/pay/session-file";
import { fakeGateway, KEY, MANIFEST, priceFor, PROVIDER } from "./fake-gateway";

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

async function mcp(buyer: CuspBuyer, x402?: Parameters<typeof createCuspMcpServer>[0]["x402"], session?: Parameters<typeof createCuspMcpServer>[0]["session"]) {
  const server = createCuspMcpServer({ buyer, x402, session, agentsMd: "# CUSP" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);
const FREE = ["cusp_endpoints", "cusp_models", "cusp_providers", "cusp_quote", "cusp_receipt", "cusp_top_up", "cusp_verify_receipt"];

test("MCP: only free tools without a key; with one, cusp_chat returns a checked answer", async () => {
  const g = fakeGateway();
  const ro = await mcp(new CuspBuyer({ baseUrl: BASE, fetch: g.fetch }));
  assert.deepEqual((await ro.listTools()).tools.map((t) => t.name).sort(), FREE);
  const needsKey = (await ro.callTool({ name: "cusp_chat", arguments: { model: "m", messages: ask } })) as { isError?: boolean; content: { text: string }[] };
  assert.equal(needsKey.isError, true);
  assert.match(needsKey.content[0]!.text, /needs a CUSP API key/);
  const c = await mcp(new CuspBuyer({ baseUrl: BASE, apiKey: KEY, fetch: g.fetch }));
  assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), [...FREE, "cusp_account", "cusp_approval", "cusp_budget", "cusp_chat"].sort());
  const providers = text(await c.callTool({ name: "cusp_providers", arguments: { model: "qwen/qwen3-8b" } }));
  assert.deepEqual(providers.map((p: { name: string; online: boolean }) => [p.name, p.online]), [["cusp-house", true], ["zz-offline", false]], "online first, filtered by model");
  assert.equal(text(await c.callTool({ name: "cusp_models", arguments: {} }))[0].id, "qwen/qwen3-8b");
  assert.equal(text(await c.callTool({ name: "cusp_endpoints", arguments: { model: "qwen/qwen3-8b" } }))[0].tier, "signed");
  const r = text(await c.callTool({ name: "cusp_chat", arguments: { model: "qwen/qwen3-8b", messages: ask, provider: { sort: "latency" } } }));
  assert.deepEqual([r.text, r.receiptOk, r.costMicro], ["Seven.", true, "31"]);
  assert.equal(r.receiptUrl, `${BASE}/v1/generation?id=${r.requestId}`);
  assert.equal(r.budgetLeftMicro, "969", "the gateway's budget header reaches the agent");
  const b = text(await c.callTool({ name: "cusp_budget", arguments: {} }));
  assert.deepEqual([b.creditsMicro, b.rules.totalLeftMicro, b.rules.allowedModels, b.leftMicro], ["2000000", "969", ["qwen/qwen3-8b"], "969"]);
  assert.equal(b.refusals.key_total_cap.rule, "total_cap_micro");
  const quiet = text(await c.callTool({ name: "cusp_chat", arguments: { model: "qwen/qwen3-8b", messages: ask, maxTokens: 64, thinking: false } }));
  assert.equal(quiet.receiptOk, true, "the switch the gateway appends is part of the checked request");
  assert.deepEqual((g.calls.at(-1)!.body as { reasoning?: unknown }).reasoning, { effort: "none" });
  // Above the owner's approval threshold: a readable refusal, the approval's state, then the same request with it.
  const big = { model: "qwen/qwen3-8b", messages: ask, maxTokens: 700 };
  const refused = (await c.callTool({ name: "cusp_chat", arguments: big })) as { isError?: boolean; content: { text: string }[] };
  assert.equal(refused.isError, true);
  const why = JSON.parse(refused.content[0]!.text);
  assert.deepEqual([why.status, why.code, why.rule, why.approval_id], [403, "approval_required", "approval_above_micro", "ap1"]);
  assert.match(why.next, /cusp_approval/);
  assert.equal(text(await c.callTool({ name: "cusp_approval", arguments: { approvalId: "ap1" } })).status, "approved");
  const approved = text(await c.callTool({ name: "cusp_chat", arguments: { ...big, approvalId: "ap1" } }));
  assert.equal(approved.receiptOk, true);
  assert.equal(text(await c.callTool({ name: "cusp_receipt", arguments: { requestId: r.requestId } })).id, r.requestId);
  const v = text(await c.callTool({ name: "cusp_verify_receipt", arguments: { requestId: r.requestId } }));
  assert.equal(v.receiptOk, true, v.failedChecks.join(","));
  assert.ok(v.checks.some((x: { name: string }) => x.name === "countersignature"));
  assert.equal(text(await c.callTool({ name: "cusp_account", arguments: {} })).mode, "credits");
  const err = (await c.callTool({ name: "cusp_endpoints", arguments: { model: "nope" } })) as { isError?: boolean };
  assert.equal(err.isError, true);
  const bad = (await c.callTool({ name: "cusp_chat", arguments: { model: "qwen/qwen3-8b", messages: [] } })) as { isError?: boolean; content: { text: string }[] };
  assert.equal(bad.isError, true);
  assert.match(bad.content[0]!.text, /invalid arguments/);
  const res = await c.readResource({ uri: "cusp://agents.md" });
  assert.equal((res.contents[0] as { text: string }).text, "# CUSP");
});

test("MCP: cusp_quote reads the 402 price without paying, cusp_top_up lists the ways to add credits", async () => {
  const g = fakeGateway();
  const c = await mcp(new CuspBuyer({ baseUrl: BASE, fetch: g.fetch, maxTokensPerRequest: 256 }));
  const q = text(await c.callTool({ name: "cusp_quote", arguments: { model: "qwen/qwen3-8b", maxTokens: 1000 } }));
  assert.deepEqual([q.maxTokens, q.maxCostMicro, q.options[0].scheme, q.options[0].assetName], [256, priceFor(256), "exact", "CUSP USDC"]);
  assert.equal(g.x402Paid.length, 0);
  const t = text(await c.callTool({ name: "cusp_top_up", arguments: {} }));
  assert.equal(t.deposit.mints[0].name, "CUSP USDC");
  assert.match(t.faucet.how, /credits\/faucet/);
  const tampered = new CuspBuyer({ baseUrl: BASE, apiKey: KEY, fetch: g.fetch });
  const r = await tampered.chat({ model: "qwen/qwen3-8b", messages: ask });
  const cusp = (await new CuspApi({ baseUrl: BASE, fetch: g.fetch }).generation(r.requestId!)) as unknown as { receipt: { receipt: { model: string } } };
  cusp.receipt.receipt.model = "other/model";
  const v = await tampered.verifyReceipt({ cusp: { requestId: r.requestId!, provider: PROVIDER, model: "other/model", manifestRoot: MANIFEST, tier: "signed", costMicro: "31", receipt: cusp.receipt as never, countersignature: (cusp as never as { countersignature: never }).countersignature } });
  assert.equal(v.receiptOk, false, "an edited receipt fails its signature");
  assert.ok(v.failedChecks.includes("signature"));
});

test("x402: pays the quoted price from the wallet, never above the cap, and checks the receipt", async () => {
  const g = fakeGateway();
  const payer = Keypair.generate();
  const client = new X402Client({ payer, baseUrl: BASE, fetch: g.fetch, maxTotalMicro: 150n });
  const r = await client.chat({ model: "qwen/qwen3-8b", messages: ask, max_tokens: 64 });
  assert.equal(r.completion.choices[0]!.message.content, "Seven.");
  assert.equal(r.check.ok, true, r.check.checks.filter((c) => !c.ok).map((c) => c.name).join(","));
  assert.deepEqual([r.paidMicro, r.spentMicro, r.payment?.payer], [priceFor(64), priceFor(64), payer.publicKey.toBase58()]);
  assert.deepEqual(g.x402Paid, [{ payer: payer.publicKey.toBase58(), amount: priceFor(64) }]);
  // 65 spent of 150: a request priced 101 is refused before anything is signed.
  await assert.rejects(client.chat({ model: "qwen/qwen3-8b", messages: ask, max_tokens: 100 }), X402SpendError);
  assert.equal(g.x402Paid.length, 1);
  assert.equal(client.remainingMicro, 85n);
});

test("MCP: cusp_chat_x402 is offered only with a wallet payer", async () => {
  const g = fakeGateway();
  const client = new X402Client({ payer: Keypair.generate(), baseUrl: BASE, fetch: g.fetch, maxTotalMicro: 1000n });
  const c = await mcp(new CuspBuyer({ baseUrl: BASE, fetch: g.fetch }), {
    chat: async (i) => {
      const r = await client.chat({ model: i.model, messages: i.messages, max_tokens: i.maxTokens ?? 32 });
      return { text: r.completion.choices[0]!.message.content, paidMicro: r.paidMicro, receiptOk: r.check.ok };
    },
  });
  assert.ok((await c.listTools()).tools.some((t) => t.name === "cusp_chat_x402"));
  const r = text(await c.callTool({ name: "cusp_chat_x402", arguments: { model: "qwen/qwen3-8b", messages: ask, maxTokens: 32 } }));
  assert.deepEqual([r.text, r.paidMicro, r.receiptOk], ["Seven.", priceFor(32), true]);
});

test("MCP: the session tools are offered only with a session, and reach it", async () => {
  const g = fakeGateway();
  const buyer = new CuspBuyer({ baseUrl: BASE, fetch: g.fetch });
  const without = await mcp(buyer);
  assert.ok(!(await without.listTools()).tools.some((t) => t.name.startsWith("cusp_session")));
  assert.equal(x402SessionFromEnv({ CUSP_WALLET: "/nonexistent" }), undefined, "a wallet alone does not put money in a channel");

  const dir = mkdtempSync(join(tmpdir(), "cusp-session-"));
  try {
    const wallet = join(dir, "id.json");
    writeFileSync(wallet, JSON.stringify([...Keypair.generate().secretKey]));
    const c = await mcp(buyer, undefined, x402SessionFromEnv({ CUSP_WALLET: wallet, CUSP_API_URL: BASE, CUSP_X402_SESSION_MICRO: "50000", CUSP_X402_STATE: join(dir, "s") }, { fetch: g.fetch }));
    assert.deepEqual((await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith("cusp_session")), ["cusp_session_chat", "cusp_session_status", "cusp_session_refund"]);
    assert.deepEqual(text(await c.callTool({ name: "cusp_session_status", arguments: {} })), { status: "none", capMicro: "50000" });
    // This fake offers no session, so nothing is signed and the tool says what was offered.
    const r = await c.callTool({ name: "cusp_session_chat", arguments: { model: "qwen/qwen3-8b", messages: ask } });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.content), /no metered session is offered/);
    assert.throws(() => x402SessionFromEnv({ CUSP_WALLET: wallet, CUSP_X402_SESSION_MICRO: "0.5" }), /whole number/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("x402 session file: each process gets its own channel, and a dead one's is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "cusp-session-"));
  try {
    const a = new FileX402SessionStore("Payer", dir);
    const b = new FileX402SessionStore("Payer", dir);
    assert.notEqual(a.path, b.path);
    assert.equal(a.load("Payer"), null);
    a.save({ payer: "Payer", channel: "C" } as never);
    assert.throws(() => a.load("Other"), /another wallet/);
    a.release();
    const again = new FileX402SessionStore("Payer", dir);
    assert.equal(again.path, a.path);
    assert.equal(again.load("Payer")!.channel, "C");
    again.release();
    writeFileSync(`${a.path}.lock`, "999999999");
    assert.equal(new FileX402SessionStore("Payer", dir).path, a.path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP over streamable HTTP (the gateway's /mcp handler) with the MCP SDK client: the bearer key unlocks cusp_chat", async () => {
  const g = fakeGateway();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
    const out = await handleMcpHttp(request, (r) => ({ buyer: new CuspBuyer({ baseUrl: BASE, apiKey: bearerKey(r), fetch: g.fetch }) }));
    const outHeaders: Record<string, string> = {};
    out.headers.forEach((v, k) => (outHeaders[k] = v));
    res.writeHead(out.status, outHeaders);
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`);
  try {
    const anon = new Client({ name: "anon", version: "0" });
    await anon.connect(new StreamableHTTPClientTransport(url));
    assert.deepEqual((await anon.listTools()).tools.map((t) => t.name).sort(), FREE);
    await anon.close();
    const keyed = new Client({ name: "keyed", version: "0" });
    await keyed.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${KEY}` } } }));
    assert.ok((await keyed.listTools()).tools.some((t) => t.name === "cusp_chat"));
    const r = text(await keyed.callTool({ name: "cusp_chat", arguments: { model: "qwen/qwen3-8b", messages: ask } }));
    assert.deepEqual([r.text, r.receiptOk], ["Seven.", true]);
    await keyed.close();
    assert.equal((await fetch(url)).status, 405, "no server-to-client stream: stateless");
  } finally {
    server.close();
  }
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
