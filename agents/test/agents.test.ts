/**
 * Offline checks of the two agent surfaces: the Solana Agent Kit plugin (registered on a real SolanaAgentKit, actions
 * run through Agent Kit's own executeAction) and the MCP server (driven by the MCP SDK client over an in-memory
 * transport, with a fake buyer). The on-chain flow is covered by localnet.test.ts against the local stack.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@cusp/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createVercelAITools, executeAction, KeypairWallet, SolanaAgentKit } from "solana-agent-kit";

import { createCuspPlugin } from "../src/agent-kit/plugin";
import { createCuspMcpServer, type BuyerPort } from "../src/mcp/server";
import type { Quote } from "../src/quote";

const RPC = "http://127.0.0.1:1"; // never reached by these tests

function agentWith(opts: Parameters<typeof createCuspPlugin>[0] = { gatewayUrl: "http://127.0.0.1:2" }) {
  const kp = Keypair.generate();
  return new SolanaAgentKit(new KeypairWallet(kp, RPC), RPC, {}).use(createCuspPlugin(opts));
}

test("the plugin registers on Solana Agent Kit with its methods and four actions", () => {
  const agent = agentWith();
  assert.deepEqual(
    agent.actions.map((a) => a.name),
    ["CUSP_QUOTE_INFERENCE", "CUSP_BUY_INFERENCE", "CUSP_CALL_INFERENCE", "CUSP_CLOSE_CHANNEL"],
  );
  for (const m of ["cuspModels", "cuspQuote", "cuspBuyInference", "cuspOpenChannel", "cuspCall", "cuspClose"]) {
    assert.equal(typeof (agent.methods as Record<string, unknown>)[m], "function", m);
  }
  // Every action's examples validate against its own schema.
  for (const a of agent.actions) for (const group of a.examples) for (const ex of group) assert.ok(a.schema.safeParse(ex.input).success, `${a.name} example`);
});

test("actions convert to LLM tools through Agent Kit's adapters", () => {
  const agent = agentWith();
  // Agent Kit keys Vercel AI tools by index and carries the action name as the tool id.
  const tools = Object.values(createVercelAITools(agent, agent.actions)) as { id?: string; parameters?: unknown }[];
  assert.deepEqual(
    tools.map((t) => t.id),
    ["CUSP_QUOTE_INFERENCE", "CUSP_BUY_INFERENCE", "CUSP_CALL_INFERENCE", "CUSP_CLOSE_CHANNEL"],
  );
  for (const t of tools) assert.ok(t.parameters, `${t.id} has parameters`);
});

test("executeAction rejects malformed input before anything is spent", async () => {
  const agent = agentWith();
  const buy = agent.actions.find((a) => a.name === "CUSP_BUY_INFERENCE")!;
  const r = await executeAction(buy, agent, { modelId: "m", tokens: "-5", messages: [] });
  assert.equal(r.status, "error");
  assert.equal(r.code, "VALIDATION_ERROR");
});

test("the per-purchase token cap is enforced before any RPC", async () => {
  const agent = agentWith({ gatewayUrl: "http://127.0.0.1:2", maxTokensPerBuy: 1_000n });
  const quote = agent.actions.find((a) => a.name === "CUSP_QUOTE_INFERENCE")!;
  const r = await executeAction(quote, agent, { modelId: "m", tokens: "5000" });
  assert.equal(r.status, "error");
  assert.match(String(r.message), /at most 1000 per purchase/);
});

// ---------------------------------------------------------------- MCP

const fakeQuote: Quote = {
  modelId: "m/8b",
  listing: "L",
  block: "B",
  provider: "P",
  providerName: "Atlas",
  providerScoreBps: 10_000,
  pricePerM: 330_000n,
  qty: 2_000n,
  cost: 660n,
  windowEnd: 2_000_000_000,
  channelDisputeSecs: 600,
};

function fakeBuyer(calls: string[]): BuyerPort {
  return {
    models: async () => [{ modelId: "m/8b", verified: true, cheapestPricePerM: "330000", cheapestUsdPerMillionTokens: "0.330000", listed: "150000000" }],
    quote: async (req) => {
      calls.push(`quote ${req.modelId} ${req.tokens} ${req.maxPricePerM ?? "-"}`);
      return { ok: true, quote: fakeQuote, alternatives: [] };
    },
    buyInference: async (req) => {
      calls.push(`buy ${req.tokens}`);
      return { quote: { ...fakeQuote, pricePerM: "330000", qty: "2000", cost: "660", priceUsdPerMillionTokens: "0.330000", costUsd: "0.000660" }, buySignature: "sig", channel: "C", call: { text: "[stub] hi", model: "m/8b", channel: "C", owed: "42", totalTokens: 42, provider: "P", receiptVerified: true, checks: [] } };
    },
    call: async () => {
      throw new Error("not used");
    },
    close: async (block) => ({ block, channel: "C", state: "close-requested", closableAt: 1, signatures: ["s"] }),
  };
}

async function connect(canSpend: boolean, calls: string[], maxPricePerM?: bigint) {
  const server = createCuspMcpServer({ buyer: fakeBuyer(calls), canSpend, maxTokensPerBuy: 10_000n, maxPricePerM, llmsTxt: "# CUSP\n" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

test("MCP: without a wallet only the read-only tools are offered", async () => {
  const c = await connect(false, []);
  const names = (await c.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["cusp_models", "cusp_quote"]);
  const res = await c.readResource({ uri: "cusp://llms.txt" });
  assert.equal((res.contents[0] as { text: string }).text, "# CUSP\n");
  await c.close();
});

test("MCP: with a wallet the spending tools are offered and annotated", async () => {
  const c = await connect(true, []);
  const tools = (await c.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ["cusp_buy_inference", "cusp_chat", "cusp_close", "cusp_models", "cusp_quote"]);
  assert.equal(tools.find((t) => t.name === "cusp_quote")!.annotations?.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "cusp_buy_inference")!.annotations?.readOnlyHint, false);
  await c.close();
});

test("MCP: quote applies the server price cap; buy refuses past the token cap", async () => {
  const calls: string[] = [];
  const c = await connect(true, calls, 300_000n);
  const q = await c.callTool({ name: "cusp_quote", arguments: { modelId: "m/8b", tokens: "2000", maxPricePerM: "900000" } });
  assert.equal(calls[0], "quote m/8b 2000 300000"); // the tighter of the two limits
  assert.equal(JSON.parse((q.content as { text: string }[])[0].text).quote.costUsd, "0.000660");

  const big = await c.callTool({ name: "cusp_buy_inference", arguments: { modelId: "m/8b", tokens: "20000", messages: [{ role: "user", content: "hi" }] } });
  assert.equal(big.isError, true);
  assert.match((big.content as { text: string }[])[0].text, /at most 10000 per purchase/);

  const ok = await c.callTool({ name: "cusp_buy_inference", arguments: { modelId: "m/8b", tokens: "2000", messages: [{ role: "user", content: "hi" }] } });
  assert.notEqual(ok.isError, true);
  assert.equal(JSON.parse((ok.content as { text: string }[])[0].text).call.receiptVerified, true);
  assert.deepEqual(calls, ["quote m/8b 2000 300000", "buy 2000"]);
  await c.close();
});
