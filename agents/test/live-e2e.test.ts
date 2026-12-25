/**
 * The agent surfaces end to end against the live gateway, as an agent would meet them, with throwaway wallets and a
 * spend cap on every paying gate:
 *
 *   mcp-remote   the gateway's /mcp with no key: initialize, the free tools, a quote, top-up terms, refusals
 *   credits      a fresh wallet signs in, claims the daily faucet, makes a key; /mcp with that key chats, the
 *                receipt checks out, the account is billed exactly costMicro
 *   x402         agents/examples/x402-agent.ts pays one answer from a wallet under --max-usdc; the payment is on
 *                chain and the wallet paid exactly what PAYMENT-RESPONSE says; a price over the cap is refused
 *                with exit 2 and nothing moves
 *   mcp-stdio    the local stdio server as a separate process with a wallet: cusp_chat_x402
 *   session      the agent opens its own payment channel (payee CUSP, every split to the vault) and pays two
 *                answers with vouchers signed only after each receipt checks out
 *   agent        a headless coding agent in a sandbox folder, given only the one prompt and the skill, connects
 *                through MCP and reports a receipt; the harness checks that receipt by its request id
 *
 * Skipped unless CUSP_E2E_KEYS names a folder with x402-payer.json, session-payer.json and credits-wallet.json
 * (Solana keypair files, never committed). CUSP_E2E_OUT writes the evidence as JSON. CUSP_E2E_AGENT=claude runs the
 * agent gate with the `claude` CLI. CUSP_API_URL (default https://api.cusp.fi), CUSP_RPC (default the public
 * endpoint of the cluster the 402 names).
 *
 *   CUSP_E2E_KEYS=~/keys CUSP_E2E_OUT=/tmp/e2e.json npm --prefix agents run test:e2e
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { CuspApi } from "@cusp/sdk/api";
import { CuspBuyer } from "@cusp/sdk/buyer";
import { openIx } from "@cusp/sdk/payment-channels";
import { checkCuspMeta } from "@cusp/sdk/response";
import { publicKeyOf, seedFromSecretKey, signDetached } from "@cusp/sdk/receipt-v1";
import { CuspSession } from "@cusp/sdk/session";
import { associatedTokenAddress, parsePaymentRequired } from "@cusp/sdk/x402";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

const KEYS = process.env.CUSP_E2E_KEYS?.replace(/^~(?=\/)/, process.env.HOME ?? "~");
const BASE = (process.env.CUSP_API_URL ?? "https://api.cusp.fi").replace(/\/+$/, "");
const MCP = `${BASE}/mcp`;
const skip = !KEYS || !existsSync(join(KEYS, "x402-payer.json")) ? "set CUSP_E2E_KEYS to a folder of throwaway keypair files" : false;
const AGENTS = fileURLToPath(new URL("..", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));
const TSX = join(AGENTS, "node_modules/.bin/tsx");

/** Caps, in micro-USDC: the most any gate may spend. */
const CAP = { x402: 10_000n, stdio: 20_000n, sessionPerRequest: 50_000n, sessionDeposit: 300_000n, chatTokens: 32 };

type Gate = { gate: string; ok: boolean; detail: Record<string, unknown> };
const gates: Gate[] = [];
const record = (gate: string, ok: boolean, detail: Record<string, unknown>) => gates.push({ gate, ok, detail });
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const keypair = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(KEYS!, name), "utf8")) as number[]));
const ask = (q: string) => [{ role: "user" as const, content: q }];
const shared: { key?: string; model?: string; feePayer?: string; payTo?: string; mint?: string; rpc?: string } = {};

after(() => {
  if (process.env.CUSP_E2E_OUT) writeFileSync(process.env.CUSP_E2E_OUT, JSON.stringify({ at: new Date().toISOString(), base: BASE, gates }, null, 2));
});

async function rpc(method: string, params: unknown, key?: string, id = 1): Promise<{ status: number; headers: Headers; body: any }> {
  const r = await fetch(MCP, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
}
const call = async (name: string, args: Record<string, unknown>, key?: string) => {
  const r = await rpc("tools/call", { name, arguments: args }, key);
  const res = r.body?.result;
  const text = res?.content?.[0]?.text ?? "";
  let data: any = res?.structuredContent;
  if (!data) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { isError: !!res?.isError, text, data };
};

async function liveModel(): Promise<string> {
  if (process.env.CUSP_MODEL) return process.env.CUSP_MODEL;
  const models = await new CuspBuyer({ baseUrl: BASE }).models();
  const live = models.filter((m) => m.endpoints > 0).sort((a, b) => Number(a.price.completion ?? 1e9) - Number(b.price.completion ?? 1e9));
  assert.ok(live.length, "no model has a live endpoint");
  return live[0]!.id;
}

async function tokenBalance(conn: Connection, owner: PublicKey, mint: string): Promise<bigint> {
  const ata = associatedTokenAddress(new PublicKey(mint), owner);
  const b = await conn.getTokenAccountBalance(ata).catch(() => null);
  return BigInt(b?.value.amount ?? "0");
}

test("mcp-remote: the free tools, a quote and the refusals, with no key", { skip }, async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cusp-e2e", version: "1" } });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "cusp");
  const list = await rpc("tools/list", {});
  const names = (list.body.result.tools as { name: string }[]).map((t) => t.name).sort();
  for (const t of ["cusp_endpoints", "cusp_models", "cusp_quote", "cusp_receipt", "cusp_top_up", "cusp_verify_receipt"]) assert.ok(names.includes(t), `${t} is offered without a key`);
  for (const t of ["cusp_chat", "cusp_account", "cusp_budget"]) assert.ok(!names.includes(t), `${t} needs a key`);
  if (names.includes("cusp_providers")) {
    const providers = await call("cusp_providers", {});
    assert.equal(providers.isError, false, providers.text);
    assert.ok(providers.data.some((p: { online: boolean }) => p.online), "a provider is online");
  }
  const models = await call("cusp_models", {});
  assert.equal(models.isError, false, models.text);
  shared.model = await liveModel();
  const quote = await call("cusp_quote", { model: shared.model, maxTokens: CAP.chatTokens });
  assert.equal(quote.isError, false, quote.text);
  assert.ok(BigInt(quote.data.maxCostMicro) > 0n, "a price");
  const top = await call("cusp_top_up", {});
  assert.match(top.text, /faucet/i);
  const keyed = await call("cusp_chat", { model: shared.model, messages: ask("hi") });
  assert.equal(keyed.isError, true, "cusp_chat needs a key");
  const bad = await call("cusp_quote", { model: 7 });
  assert.equal(bad.isError, true, "invalid arguments are refused");
  const get = await fetch(MCP);
  assert.equal(get.status, 405);
  // The 402's terms, for the paying gates.
  const q = await new CuspBuyer({ baseUrl: BASE }).quote({ model: shared.model, maxTokens: CAP.chatTokens, messages: ask("hi") });
  const exact = q.options.find((a) => a.scheme === "exact");
  assert.ok(exact, "an exact offer");
  shared.feePayer = exact.extra.feePayer as string;
  shared.payTo = exact.payTo;
  shared.mint = exact.asset;
  shared.rpc = process.env.CUSP_RPC ?? "https://api.devnet.solana.com";
  assert.equal(parsePaymentRequired(Buffer.from(JSON.stringify(q.paymentRequired)).toString("base64")).x402Version, 2);
  record("mcp-remote", true, { protocol: init.headers.get("mcp-protocol-version"), freeTools: names.length, model: shared.model, quoteMaxCostMicro: quote.data.maxCostMicro, options: quote.data.options?.length ?? null, getStatus: get.status });
});

/** Top up credits from the wallet: one TransferChecked to the vault's token account, then POST its signature. */
async function deposit(conn: Connection, kp: Keypair, session: string, micro: bigint): Promise<{ signature: string; creditedMicro: string; balanceMicro: string }> {
  const terms = (await (await fetch(`${BASE}/v1/credits/deposit`)).json()) as { mints: { mint: string; tokenAccount: string; decimals: number }[] };
  const m = terms.mints.find((x) => x.mint === shared.mint) ?? terms.mints[0]!;
  const mint = new PublicKey(m.mint);
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(micro, 1);
  data[9] = m.decimals;
  const ix = new TransactionInstruction({ programId: TOKEN_PROGRAM, data, keys: [{ pubkey: associatedTokenAddress(mint, kp.publicKey), isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: new PublicKey(m.tokenAccount), isSigner: false, isWritable: true }, { pubkey: kp.publicKey, isSigner: true, isWritable: false }] });
  const tx = new Transaction().add(ix);
  tx.feePayer = kp.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(kp);
  const signature = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${BASE}/v1/credits/deposit`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ signature }) });
    const j = (await r.json()) as any;
    if (r.ok) return { signature, creditedMicro: j.creditedMicro, balanceMicro: j.balance.creditsMicro };
    if (j?.error?.code !== "deposit_pending") throw new Error(`deposit refused: ${JSON.stringify(j.error)}`);
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  throw new Error("deposit never confirmed");
}

test("credits: a fresh wallet signs in, tops up (faucet, else a deposit), makes a key and chats through MCP", { skip }, async () => {
  const kp = keypair("credits-wallet.json");
  const seed = seedFromSecretKey(kp.secretKey);
  const api = new CuspApi({ baseUrl: BASE });
  const signed = await api.signIn(publicKeyOf(seed), (m) => Buffer.from(signDetached(seed, m), "hex"));
  const client = signed.client;
  let credits = BigInt(signed.balance.creditsMicro);
  let topUp: Record<string, unknown> = { via: "not needed" };
  if (credits < 100_000n) {
    try {
      credits = BigInt((await client.claimFaucet()).balance.creditsMicro);
      topUp = { via: "faucet" };
    } catch (e) {
      const d = await deposit(new Connection(shared.rpc!, "confirmed"), kp, signed.session, 200_000n);
      credits = BigInt(d.balanceMicro);
      topUp = { via: "deposit", faucetRefused: (e as Error).message, depositTx: d.signature, explorer: explorer(d.signature), creditedMicro: d.creditedMicro };
      assert.equal(d.creditedMicro, "200000", "credited exactly the transfer");
    }
  }
  const { key } = await client.createKey("cusp-e2e");
  shared.key = key;
  const list = await rpc("tools/list", {}, key);
  assert.equal(list.body.result.tools.length, 8, "the key unlocks cusp_chat and cusp_account");
  const before = await call("cusp_account", {}, key);
  const chat = await call("cusp_chat", { model: shared.model, maxTokens: CAP.chatTokens, messages: ask("Say hello in five words.") }, key);
  assert.equal(chat.isError, false, chat.text);
  assert.equal(chat.data.receiptOk, true, JSON.stringify(chat.data.failedChecks));
  const verify = await call("cusp_verify_receipt", { requestId: chat.data.requestId });
  assert.equal(verify.data.receiptOk, true, verify.text);
  const afterAcct = await call("cusp_account", {}, key);
  const spent = BigInt(afterAcct.data.balance.spentMicro) - BigInt(before.data.balance.spentMicro);
  assert.equal(spent.toString(), String(chat.data.costMicro), "billed exactly costMicro");
  record("credits", true, { wallet: kp.publicKey.toBase58(), ...topUp, creditsMicro: credits.toString(), requestId: chat.data.requestId, model: chat.data.model, provider: chat.data.provider, tier: chat.data.tier, costMicro: chat.data.costMicro, billedMicro: spent.toString(), receiptOk: chat.data.receiptOk, storedReceiptOk: verify.data.receiptOk });
});

test("x402: the reference agent pays under its cap, and a price over the cap moves nothing", { skip }, async () => {
  const conn = new Connection(shared.rpc!, "confirmed");
  const kp = keypair("x402-payer.json");
  const env = { ...process.env, CUSP_WALLET: join(KEYS!, "x402-payer.json"), CUSP_API_URL: BASE };
  const run = (cap: string) => spawnSync(TSX, ["examples/x402-agent.ts", "--model", shared.model!, "--max-tokens", String(CAP.chatTokens), "--max-usdc", cap, "--json", "Name one prime number."], { cwd: AGENTS, env, encoding: "utf8", timeout: 120_000 });

  const b0 = await tokenBalance(conn, kp.publicKey, shared.mint!);
  const refused = run("0.000001");
  assert.equal(refused.status, 2, refused.stderr || refused.stdout);
  const b1 = await tokenBalance(conn, kp.publicKey, shared.mint!);
  assert.equal(b1, b0, "a refusal moves nothing");

  const paid = run((Number(CAP.x402) / 1e6).toFixed(6));
  assert.equal(paid.status, 0, paid.stderr || paid.stdout);
  const out = JSON.parse(paid.stdout.slice(paid.stdout.indexOf("{")));
  assert.equal(out.receiptOk, true);
  assert.equal(out.storedReceiptOk, true);
  assert.ok(BigInt(out.paidMicro) <= CAP.x402);
  const tx = await conn.getTransaction(out.paymentTransaction, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  assert.ok(tx && !tx.meta?.err, "the payment is on chain");
  const b2 = await tokenBalance(conn, kp.publicKey, shared.mint!);
  assert.equal((b1 - b2).toString(), String(out.paidMicro), "the wallet paid exactly the price");
  record("x402", true, { wallet: kp.publicKey.toBase58(), refusedExit: refused.status, paidMicro: out.paidMicro, capMicro: CAP.x402.toString(), model: out.model, provider: out.provider, tier: out.tier, receiptOk: out.receiptOk, storedReceiptOk: out.storedReceiptOk, tx: out.paymentTransaction, explorer: explorer(out.paymentTransaction) });
});

test("mcp-stdio: the local server with a wallet pays one answer with cusp_chat_x402", { skip }, async () => {
  const transport = new StdioClientTransport({
    command: TSX,
    args: ["src/mcp/server.ts"],
    cwd: AGENTS,
    env: { ...(process.env as Record<string, string>), CUSP_API_URL: BASE, CUSP_WALLET: join(KEYS!, "x402-payer.json"), CUSP_X402_MAX_MICRO: CAP.stdio.toString(), ...(shared.key ? { CUSP_API_KEY: shared.key } : {}) },
    stderr: "ignore",
  });
  const client = new Client({ name: "cusp-e2e", version: "1" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("cusp_chat_x402"), tools.join(","));
    const r = (await client.callTool({ name: "cusp_chat_x402", arguments: { model: shared.model, maxTokens: CAP.chatTokens, messages: ask("Name one colour.") } })) as { isError?: boolean; content: { text: string }[]; structuredContent?: any };
    assert.ok(!r.isError, r.content?.[0]?.text);
    const data = r.structuredContent ?? JSON.parse(r.content[0]!.text);
    assert.equal(data.receiptOk, true, JSON.stringify(data));
    assert.ok(BigInt(data.paidMicro ?? data.costMicro) <= CAP.stdio);
    record("mcp-stdio", true, { tools: tools.length, model: data.model, provider: data.provider, tier: data.tier, paidMicro: data.paidMicro ?? null, receiptOk: data.receiptOk, tx: data.paymentTransaction ?? null, ...(data.paymentTransaction ? { explorer: explorer(data.paymentTransaction) } : {}) });
  } finally {
    await client.close();
  }
});

test("session: the agent opens its own channel and pays two answers, a voucher only after each receipt", { skip }, async () => {
  const conn = new Connection(shared.rpc!, "confirmed");
  const payer = keypair("session-payer.json");
  const keyFile = join(KEYS!, "session-key.json");
  if (!existsSync(keyFile)) writeFileSync(keyFile, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  const sessionKp = keypair("session-key.json");
  const mint = new PublicKey(shared.mint!);
  const salt = BigInt(Date.now());
  const openSlot = BigInt(await conn.getSlot("confirmed"));
  const { ix, channel } = openIx({ payer: payer.publicKey, rentPayer: payer.publicKey, payee: new PublicKey(shared.feePayer!), mint, authorizedSigner: sessionKp.publicKey, salt, openSlot, deposit: CAP.sessionDeposit, gracePeriod: 3600, splits: [{ recipient: new PublicKey(shared.payTo!), bps: 10_000 }] });
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ix);
  tx.feePayer = payer.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(payer);
  const openSig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature: openSig, blockhash, lastValidBlockHeight }, "confirmed");

  const session = new CuspSession({ baseUrl: BASE, channel: channel.toBase58(), sessionKey: seedFromSecretKey(sessionKp.secretKey), depositMicro: CAP.sessionDeposit, maxPerRequestMicro: CAP.sessionPerRequest });
  const answers: { requestId: string; costMicro: string; tier: string; receiptOk: boolean }[] = [];
  for (const q of ["Name a prime.", "Name another."]) {
    const r = await session.chat({ model: shared.model!, messages: ask(q), max_tokens: CAP.chatTokens });
    assert.ok(r.cusp, "a cusp object");
    assert.ok(r.check.ok, JSON.stringify(r.check.checks.filter((c) => !c.ok)));
    const stored = checkCuspMeta(r.cusp);
    answers.push({ requestId: r.cusp.requestId, costMicro: r.cusp.costMicro, tier: r.cusp.tier, receiptOk: r.check.ok && stored.ok });
  }
  const st = await session.current();
  const sum = answers.reduce((n, a) => n + BigInt(a.costMicro), 0n);
  assert.equal(st.acceptedMicro, sum.toString(), "accepted equals the sum of what was billed");
  assert.equal(st.requests, 2);
  record("session", true, { payer: payer.publicKey.toBase58(), channel: channel.toBase58(), depositMicro: CAP.sessionDeposit.toString(), openTx: openSig, explorer: explorer(openSig), answers, acceptedMicro: st.acceptedMicro });
});

test("agent: a headless coding agent follows the prompt and the skill, and its receipt checks out", { skip: skip || (process.env.CUSP_E2E_AGENT !== "claude" ? "set CUSP_E2E_AGENT=claude" : false) }, async () => {
  assert.ok(shared.key, "the credits gate made a key");
  const box = mkdtempSync(join(tmpdir(), "cusp-agent-"));
  mkdirSync(join(box, ".claude/skills/cusp"), { recursive: true });
  writeFileSync(join(box, ".claude/skills/cusp/SKILL.md"), readFileSync(join(REPO, "public/skills/cusp/SKILL.md")));
  const cfg = join(box, "mcp.json");
  writeFileSync(cfg, JSON.stringify({ mcpServers: { cusp: { type: "http", url: MCP, headers: { Authorization: `Bearer ${shared.key}` } } } }), { mode: 0o600 });
  const prompt = [
    "Read https://cusp.fi/agents/developers.md and set up CUSP as my inference provider, with a spend cap of 1 USDC.",
    "The cusp MCP server is already connected with my key, and the skill is installed: do not change any configuration or install anything.",
    `Then ask ${shared.model} to say hello in five words, with maxTokens ${CAP.chatTokens}.`,
    'End your reply with one line of JSON: {"requestId": ..., "model": ..., "provider": ..., "tier": ..., "costMicro": ..., "receiptOk": ...}',
  ].join(" ");
  const r = spawnSync("claude", ["-p", prompt, "--mcp-config", cfg, "--strict-mcp-config", "--allowedTools", "mcp__cusp__cusp_models,mcp__cusp__cusp_quote,mcp__cusp__cusp_chat,mcp__cusp__cusp_account,mcp__cusp__cusp_verify_receipt,mcp__cusp__cusp_endpoints,WebFetch,Skill", "--max-turns", "20", "--output-format", "json"], { cwd: box, encoding: "utf8", timeout: 600_000, env: { ...process.env, CUSP_API_KEY: "" } });
  assert.equal(r.status, 0, r.stderr.slice(-500));
  const out = JSON.parse(r.stdout);
  const text: string = out.result ?? "";
  const line = text.trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
  assert.ok(line, `no JSON line in the agent's answer: ${text.slice(-400)}`);
  const claim = JSON.parse(line.replace(/^```(json)?|```$/g, ""));
  assert.equal(claim.receiptOk, true);
  const g = await new CuspBuyer({ baseUrl: BASE }).verifyReceipt({ requestId: claim.requestId });
  assert.equal(g.receiptOk, true, JSON.stringify(g.failedChecks));
  record("agent", true, { agent: "claude -p (headless, sandbox folder, strict MCP config)", turns: out.num_turns ?? null, requestId: claim.requestId, model: claim.model, provider: claim.provider, tier: claim.tier, costMicro: String(claim.costMicro), agentSaysReceiptOk: claim.receiptOk, harnessReceiptOk: g.receiptOk, harnessCostMicro: g.costMicro });
});
