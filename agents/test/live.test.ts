/**
 * Every agent surface against a real CUSP gateway (api/): the buyer, the MCP server over stdio as a separate process,
 * the Agent Kit plugin with a fresh wallet that signs in for starter credits, and the pay.sh house buyer over HTTP.
 * Each answer's receipt must check out. Run by scripts/agents-e2e.sh; skipped unless CUSP_API_URL and CUSP_API_KEY
 * are set. CUSP_MODEL picks the model (default: the first with a live endpoint).
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { CuspApi } from "@cusp/sdk/api";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Keypair } from "@solana/web3.js";
import { executeAction, KeypairWallet, SolanaAgentKit } from "solana-agent-kit";

import { createCuspPlugin } from "../src/agent-kit/plugin";
import { CuspBuyer } from "../src/buyer";
import { startHouseBuyer } from "../src/pay/house-buyer";

const URL_ = process.env.CUSP_API_URL;
const KEY = process.env.CUSP_API_KEY;
const skip = !URL_ || !KEY ? "set CUSP_API_URL and CUSP_API_KEY (scripts/agents-e2e.sh does)" : false;
const ask = (q: string) => [{ role: "user" as const, content: q }];
/** CUSP's own test traffic: left out of the public speed figures. */
const ours: typeof fetch = (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), "x-cusp-traffic": "internal" } });
const evidence: Record<string, unknown> = {};

async function liveModel(): Promise<string> {
  if (process.env.CUSP_MODEL) return process.env.CUSP_MODEL;
  const m = (await new CuspBuyer({ baseUrl: URL_ }).models()).find((x) => x.endpoints > 0);
  assert.ok(m, "no model has a live endpoint");
  return m.id;
}

test("live: buyer pays and the receipt checks out", { skip }, async () => {
  const model = await liveModel();
  const b = new CuspBuyer({ baseUrl: URL_, apiKey: KEY, maxTokensPerRequest: 64, fetch: ours });
  const r = await b.chat({ model, messages: ask("Name one prime number.") });
  assert.equal(r.receiptOk, true, r.failedChecks.join(","));
  assert.ok(BigInt(r.costMicro) > 0n, "billed");
  const g = await b.generation(r.requestId!);
  assert.equal(g.id, r.requestId);
  evidence.buyer = { model, requestId: r.requestId, provider: r.provider, tier: r.tier, costMicro: r.costMicro };
});

test("live: MCP server over stdio lists models and runs a checked chat", { skip }, async () => {
  const model = await liveModel();
  const server = fileURLToPath(new URL("../src/mcp/server.ts", import.meta.url));
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", server], env: { ...process.env, CUSP_API_URL: URL_!, CUSP_API_KEY: KEY!, CUSP_MAX_TOKENS: "64" } as Record<string, string>, stderr: "ignore" });
  const client = new Client({ name: "agents-e2e", version: "0" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    for (const t of ["cusp_account", "cusp_budget", "cusp_chat", "cusp_endpoints", "cusp_models", "cusp_providers", "cusp_quote", "cusp_receipt", "cusp_verify_receipt"]) assert.ok(tools.includes(t), `${t} is offered with a key`);
    const out = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);
    const budget = out(await client.callTool({ name: "cusp_budget", arguments: {} }));
    assert.equal(budget.local.maxTokensPerRequest, 64);
    assert.ok(budget.refusals.model_not_allowed, "the refusal codes are listed");
    assert.ok(out(await client.callTool({ name: "cusp_models", arguments: {} })).some((m: { id: string }) => m.id === model));
    const r = out(await client.callTool({ name: "cusp_chat", arguments: { model, messages: ask("Say hello in three words.") } }));
    assert.equal(r.receiptOk, true, JSON.stringify(r.failedChecks));
    assert.equal(out(await client.callTool({ name: "cusp_receipt", arguments: { requestId: r.requestId } })).id, r.requestId);
    evidence.mcp = { model, requestId: r.requestId, tier: r.tier, costMicro: r.costMicro };
  } finally {
    await client.close();
  }
});

test("live: Agent Kit agent signs in with its own wallet and runs CUSP_CHAT", { skip }, async () => {
  const model = await liveModel();
  const kp = Keypair.generate();
  const agent = new SolanaAgentKit(new KeypairWallet(kp, "http://127.0.0.1:1"), "http://127.0.0.1:1", {}).use(createCuspPlugin({ baseUrl: URL_, maxTokensPerRequest: 64 }));
  const chat = agent.actions.find((a) => a.name === "CUSP_CHAT")!;
  const r = (await executeAction(chat, agent, { model, messages: ask("What is 2 + 2?") })) as Record<string, unknown>;
  assert.equal(r.status, "success", JSON.stringify(r));
  assert.equal(r.receiptOk, true, JSON.stringify(r.failedChecks));
  const acct = await (agent.methods as unknown as { cuspAccount(a: unknown): Promise<{ account: string }> }).cuspAccount(agent);
  assert.equal(acct.account, kp.publicKey.toBase58());
  evidence.agentKit = { model, wallet: kp.publicKey.toBase58(), requestId: r.requestId, costMicro: r.costMicro };
});

test("live: house buyer relays a checked answer for pay gate", { skip }, async () => {
  const model = await liveModel();
  const h = await startHouseBuyer({ api: new CuspApi({ baseUrl: URL_, apiKey: KEY, fetch: ours }), port: 0, maxTokens: 64, log: () => {} });
  try {
    const res = await fetch(`${h.url}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model, messages: ask("One word: sky colour?") }) });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(res.headers.get("x-cusp-receipt-check"), "ok");
    const j = (await res.json()) as { usage?: { prompt_tokens: number }; cusp?: { requestId: string } };
    assert.ok(j.usage && j.usage.prompt_tokens > 0, "usage for pay to meter");
    evidence.houseBuyer = { model, requestId: j.cusp?.requestId };
  } finally {
    await h.close();
  }
});

test("live: evidence", { skip }, () => {
  if (process.env.CUSP_EVIDENCE) console.log(`CUSP_EVIDENCE ${JSON.stringify({ gateway: URL_, ...evidence })}`);
});
