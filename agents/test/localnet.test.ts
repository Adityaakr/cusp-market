/**
 * The agent surfaces against a running local CUSP stack (scripts/local-stack.sh, or scripts/agents-e2e.sh which
 * starts one): real program, real gateway with receipt verification, labeled stub models. Skipped unless
 * CUSP_STACK_JSON points at the stack's stack.json. Local test SOL and USDC only.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Connection, createCuspClient, HEADERS, Keypair, keypairWallet, verifyReceipt, type SignedReceipt } from "@cusp/sdk";
import { saveKeypair } from "@cusp/sdk/node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { executeAction, KeypairWallet, SolanaAgentKit } from "solana-agent-kit";

import { createCuspPlugin } from "../src/agent-kit/plugin";
import { CuspBuyer } from "../src/buyer";
import { startHouseBuyer, stockHouse } from "../src/pay/house-buyer";

const stackFile = process.env.CUSP_STACK_JSON;
const skip = stackFile ? false : "set CUSP_STACK_JSON to a running local stack's stack.json (scripts/agents-e2e.sh does)";
const stack = stackFile ? (JSON.parse(readFileSync(stackFile, "utf8")) as { rpc: string; gateway: string; faucet: string; programId: string; models: { modelId: string }[] }) : null;
const MODEL = "cusp-stub/llama-3.1-8b-instruct";
const evidence: Record<string, unknown> = {};

async function funded(usdc = 20): Promise<Keypair> {
  const kp = Keypair.generate();
  const r = await fetch(stack!.faucet, { method: "POST", body: JSON.stringify({ owner: kp.publicKey.toBase58(), usdc, sol: 2 }) });
  assert.equal(r.status, 200, await r.text());
  return kp;
}

const text = (r: unknown) => JSON.parse(((r as { content: { text: string }[] }).content[0]).text);

test("Solana Agent Kit: quote, buy inference, call again, close", { skip }, async () => {
  const kp = await funded();
  const agent = new SolanaAgentKit(new KeypairWallet(kp, stack!.rpc), stack!.rpc, {}).use(createCuspPlugin({ gatewayUrl: stack!.gateway, programId: stack!.programId, maxTokensPerBuy: 10_000n }));
  const act = (n: string) => agent.actions.find((a) => a.name === n)!;

  const q = await executeAction(act("CUSP_QUOTE_INFERENCE"), agent, { modelId: MODEL, tokens: "3000" });
  assert.equal(q.status, "success", JSON.stringify(q));
  assert.equal(q.ok, true);

  const usdcBefore = await agentUsdc(kp);
  const b = await executeAction(act("CUSP_BUY_INFERENCE"), agent, { modelId: MODEL, tokens: "3000", messages: [{ role: "user", content: "Agent Kit asks CUSP a question." }], maxTokens: 64 });
  assert.equal(b.status, "success", JSON.stringify(b));
  assert.equal(b.call.receiptVerified, true);
  assert.equal(BigInt(b.call.owed), BigInt(b.call.totalTokens));
  assert.equal(usdcBefore - (await agentUsdc(kp)), BigInt(b.quote.cost), "the agent paid exactly the quoted cost");

  const c = await executeAction(act("CUSP_CALL_INFERENCE"), agent, { model: MODEL, messages: [{ role: "user", content: "And a follow-up." }], maxTokens: 64 });
  assert.equal(c.status, "success", JSON.stringify(c));
  assert.equal(c.channel, b.channel);
  assert.equal(BigInt(c.owed), BigInt(b.call.owed) + BigInt(c.totalTokens), "owed is cumulative on the channel");

  const x = await executeAction(act("CUSP_CLOSE_CHANNEL"), agent, { block: b.quote.block, finalize: true });
  assert.equal(x.status, "success", JSON.stringify(x));
  assert.equal(x.state, "close-requested"); // the stack's 600 s dispute period has not passed
  assert.ok(x.closableAt > 0);
  evidence.agentKit = { quote: q.quote, buy: { cost: b.quote.cost, channel: b.channel, owed: b.call.owed, checks: b.call.checks }, followUp: { owed: c.owed }, close: x };
});

test("MCP server over stdio: tools, buy inference, chat, close", { skip }, async () => {
  const kp = await funded();
  const dir = mkdtempSync(join(tmpdir(), "cusp-mcp-"));
  saveKeypair(join(dir, "agent.json"), kp);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", fileURLToPath(new URL("../src/mcp/server.ts", import.meta.url))],
    env: { ...process.env, CUSP_RPC: stack!.rpc, CUSP_GATEWAY: stack!.gateway, CUSP_WALLET: join(dir, "agent.json"), CUSP_PROGRAM_ID: stack!.programId, CUSP_SESSION_KEYS: join(dir, "sessions"), CUSP_MAX_TOKENS_PER_BUY: "10000" } as Record<string, string>,
    stderr: "ignore",
  });
  const client = new Client({ name: "localnet-test", version: "0" });
  await client.connect(transport);
  try {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["cusp_buy_inference", "cusp_chat", "cusp_close", "cusp_models", "cusp_quote"]);
    const models = text(await client.callTool({ name: "cusp_models", arguments: {} }));
    assert.ok(models.find((m: { modelId: string }) => m.modelId === MODEL).cheapestPricePerM);

    const refused = await client.callTool({ name: "cusp_buy_inference", arguments: { modelId: MODEL, tokens: "50000", messages: [{ role: "user", content: "x" }] } });
    assert.equal(refused.isError, true, "over the per-purchase cap");

    const bought = text(await client.callTool({ name: "cusp_buy_inference", arguments: { modelId: MODEL, tokens: "2500", messages: [{ role: "user", content: "An MCP client asks CUSP." }], maxTokens: 48 } }));
    assert.equal(bought.call.receiptVerified, true);
    const chat = text(await client.callTool({ name: "cusp_chat", arguments: { model: MODEL, messages: [{ role: "user", content: "Second MCP call." }], maxTokens: 48 } }));
    assert.equal(chat.channel, bought.channel);
    assert.ok(BigInt(chat.owed) > BigInt(bought.call.owed));
    const closed = text(await client.callTool({ name: "cusp_close", arguments: { block: bought.quote.block } }));
    assert.equal(closed.state, "close-requested");
    const llms = await client.readResource({ uri: "cusp://llms.txt" });
    assert.match((llms.contents[0] as { text: string }).text, /^# CUSP/);
    evidence.mcp = { tools: names, buy: { cost: bought.quote.cost, channel: bought.channel, owed: bought.call.owed }, chat: { owed: chat.owed }, close: closed };
  } finally {
    await client.close();
  }
});

test("house buyer: OpenAI-compatible upstream for pay gate, usage and a verifiable receipt per response", { skip }, async () => {
  const kp = await funded();
  const client = createCuspClient({ connection: new Connection(stack!.rpc, "confirmed"), wallet: keypairWallet(kp) });
  const buyer = new CuspBuyer({ client, gatewayUrl: stack!.gateway });
  const channel = await stockHouse(buyer, MODEL, 5_000n);
  const house = await startHouseBuyer({ buyer, channels: new Map([[MODEL, channel]]), port: 0, log: () => {} });
  try {
    const body = { model: MODEL, messages: [{ role: "user", content: "pay.sh client via the house buyer" }], max_tokens: 40 };
    const r = await fetch(`${house.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(r.status, 200);
    const j = (await r.json()) as { usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }; choices: { message: { content: string } }[] };
    // pay gate's x402 upto meter reads these two JSON pointers.
    assert.ok(j.usage.prompt_tokens > 0 && j.usage.completion_tokens > 0);
    const receipt = JSON.parse(Buffer.from(r.headers.get(HEADERS.receipt)!, "base64").toString("utf8")) as SignedReceipt;
    assert.equal(receipt.receipt.totalTokens, j.usage.total_tokens, "the receipt meters what usage reports");
    assert.equal(verifyReceipt(receipt, { model: MODEL, responseText: j.choices[0].message.content }).ok, true, "the paying client can verify the receipt itself");
    assert.equal(r.headers.get(HEADERS.paidChannel), channel);
    const bad = await fetch(`${house.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "other/model", messages: body.messages }) });
    assert.equal(bad.status, 404);
    evidence.houseBuyer = { channel, usage: j.usage, receiptProvider: receipt.receipt.provider };
  } finally {
    await house.close();
  }
});

test("evidence", { skip }, () => {
  if (process.env.CUSP_EVIDENCE_OUT) writeFileSync(process.env.CUSP_EVIDENCE_OUT, JSON.stringify(evidence, null, 2));
});

async function agentUsdc(kp: Keypair): Promise<bigint> {
  const c = createCuspClient({ connection: new Connection(stack!.rpc, "confirmed"), wallet: keypairWallet(kp) });
  return c.usdcBalance(kp.publicKey);
}
