/**
 * Agent wallets end to end (docs/agent-wallets.md) on the real Workers runtime: `wrangler dev` with local D1 and
 * Durable Objects, a simulated provider node over the node protocol, a wallet that signs in and creates an agent key.
 * Every rule is driven through POST /v1/chat/completions with the agent's key, and each refusal is checked for its
 * code and rule, for holding nothing, and for landing in the agent's spend log.
 *
 *   npx tsx test/e2e/agent-wallets.ts                 # CUSP_E2E_PORT (default 18797), CUSP_E2E_OUT for the summary
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";

import { encodeBase58 } from "@cusp/sdk/base58";
import { seedFromSecretKey, verifyReceiptV1, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { startSimNode } from "./node-sim";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.CUSP_E2E_PORT ?? 18797);
const BASE = `http://127.0.0.1:${PORT}`;
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const QWEN = "qwen/qwen3-8b";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const results: Record<string, unknown> = { startedAt: new Date().toISOString() };
const step = (name: string, v: unknown) => {
  results[name] = v;
  console.log(`✓ ${name}`);
};

async function waitFor(url: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

type ErrorBody = { error: { code: string; rule?: string; message: string } & Record<string, unknown> };

async function main(): Promise<void> {
  if (await fetch(`${BASE}/`).then(() => true, () => false)) throw new Error(`port ${PORT} is already in use; set CUSP_E2E_PORT`);
  const persist = mkdtempSync(join(tmpdir(), "cusp-agent-e2e-"));
  const house = Keypair.generate();
  const houseNode = Keypair.generate();
  const wallet = Keypair.generate();
  const offer = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 };
  const houseProviders = [{ provider: house.publicKey.toBase58(), name: "cusp-house", operator: "cusp", status: "active", signers: [houseNode.publicKey.toBase58()], offers: { [QWEN]: offer } }];
  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);

  const router = Keypair.generate();
  const vars = { STARTER_CREDIT_MICRO: "2000000", GATEWAY_KEY: hex(Keypair.generate().secretKey.slice(0, 32)), ROUTER_KEY: hex(router.secretKey.slice(0, 32)), SESSION_SECRET: hex(Keypair.generate().secretKey.slice(0, 32)), ADMIN_TOKEN: "e2e-admin", HOUSE_PROVIDERS: JSON.stringify(houseProviders), FIRST_TOKEN_TIMEOUT_MS: "8000" };
  const dev: ChildProcess = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let devLog = "";
  dev.stdout?.on("data", (d) => (devLog += d));
  dev.stderr?.on("data", (d) => (devLog += d));
  const nodes: { close(): void }[] = [];
  try {
    await waitFor(`${BASE}/`, 90_000);
    const node = startSimNode({ gateway: BASE.replace("http", "ws"), key: seedFromSecretKey(houseNode.secretKey), provider: house.publicKey.toBase58(), engine: "stub", models: [{ id: QWEN, engineModel: "stub", manifestRoot: QWEN8B_Q4, quantization: "int4" }], capacity: 4 });
    nodes.push(node);
    assert.equal((await node.welcomed).status, "active");

    // The owner signs in with their wallet.
    const ch = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet: wallet.publicKey.toBase58() }) })).json()) as { message: string; token: string };
    const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), wallet.secretKey.slice(0, 32)));
    const owner = ((await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) })).json()) as { session: string }).session;
    const call = (token: string, path: string, init: RequestInit = {}) => fetch(`${BASE}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) } });
    const balance = async () => ((await (await call(owner, "/v1/account")).json()) as { balance: { creditsMicro: string; heldMicro: string; spentMicro: string } }).balance;
    step("owner signed in", await balance());

    // The owner creates an agent with a policy.
    const policy = { name: "research-agent", request_cap_micro: "2000", daily_cap_micro: "500000", total_cap_micro: "1000000", allowed_models: [QWEN], allowed_providers: ["cusp-house"], min_tier: "signed", rate_limit_per_min: 600, approval_above_micro: "300" };
    const created = await call(owner, "/v1/keys", { method: "POST", body: JSON.stringify(policy) });
    assert.equal(created.status, 201);
    const agent = (await created.json()) as { key: string; prefix: string } & Record<string, unknown>;
    for (const [k, v] of Object.entries(policy)) if (k !== "name") assert.deepEqual(agent[k], v, k);
    step("agent created with its policy", { prefix: agent.prefix, policy });
    const edit = async (body: unknown) => {
      const r = await call(owner, `/v1/keys/${agent.prefix}`, { method: "PATCH", body: JSON.stringify(body) });
      assert.equal(r.status, 200, await r.clone().text());
      return (await r.json()) as Record<string, unknown>;
    };

    const chat = (body: Record<string, unknown>, headers: Record<string, string> = {}) => call(agent.key, "/v1/chat/completions", { method: "POST", headers, body: JSON.stringify({ model: QWEN, max_tokens: 32, messages: [{ role: "user", content: "Say hello in five words." }], ...body }) });
    const refusals: Record<string, unknown>[] = [];
    /** A refused request: its status, code and rule, and nothing held or spent. */
    const refused = async (res: Response, status: number, code: string, rule: string | null) => {
      const before = await balance();
      const body = (await res.json()) as ErrorBody;
      assert.deepEqual([res.status, body.error.code, body.error.rule ?? null], [status, code, rule], JSON.stringify(body));
      const after = await balance();
      assert.equal(after.heldMicro, "0", `${code}: nothing held`);
      assert.equal(after.spentMicro, before.spentMicro, `${code}: nothing spent`);
      refusals.push({ status, ...body.error });
      return body.error;
    };

    // A request within every rule is answered, with a receipt and the caps left.
    const ok = await chat({});
    assert.equal(ok.status, 200, await ok.clone().text());
    const okBody = (await ok.json()) as { choices: { message: { content: string } }[]; cusp: { receipt: SignedReceiptV1; costMicro: string } };
    assert.equal(verifyReceiptV1(okBody.cusp.receipt).ok, true);
    step("a request within the policy is answered", { answer: okBody.choices[0]!.message.content, costMicro: okBody.cusp.costMicro, dailyLeft: ok.headers.get("cusp-key-daily-left-micro"), totalLeft: ok.headers.get("cusp-key-total-left-micro") });

    await refused(await chat({ model: "google/gemma-4-26b-a4b-it" }), 403, "model_not_allowed", "allowed_models");
    await edit({ allowed_providers: ["someone-else"] });
    const prov = await refused(await chat({}), 403, "provider_not_allowed", "allowed_providers");
    assert.deepEqual(prov.live_providers, ["cusp-house"]);
    await edit({ allowed_providers: null, min_tier: "audited" });
    const tier = await refused(await chat({}), 403, "tier_not_allowed", "min_tier");
    assert.equal(tier.best_tier, "signed");
    await edit({ min_tier: null, max_price: { completion: 0.01 } });
    await refused(await chat({}), 403, "price_above_key_limit", "max_price");
    await edit({ max_price: null });
    const capped = await refused(await chat({ max_tokens: 15000 }), 403, "request_cap", "request_cap_micro");
    assert.ok(BigInt(capped.needed_micro as string) > 2000n);
    step("model, provider, tier, price and per-request rules refuse by name", refusals.map((r) => [r.code, r.rule]));

    // Approval above the threshold: refused with an approval id; the owner approves; the same body goes through once.
    const big = { max_tokens: 2500 };
    const asked = await refused(await chat(big), 403, "approval_required", "approval_above_micro");
    const id = asked.approval_id as string;
    assert.match(id, /^apr_/);
    const again = (await (await chat(big)).json()) as ErrorBody;
    assert.equal(again.error.approval_id, id, "asking again for the same body reuses the waiting approval");
    assert.equal(((await (await call(agent.key, `/v1/approvals/${id}`)).json()) as { status: string }).status, "pending");
    const pending = (await (await call(owner, "/v1/approvals?status=pending")).json()) as { data: { id: string; key_name: string }[] };
    assert.deepEqual(pending.data.map((a) => [a.id, a.key_name]), [[id, "research-agent"]]);
    assert.equal((await call(agent.key, `/v1/approvals/${id}/approve`, { method: "POST" })).status, 401, "an agent cannot approve its own request");
    await refused(await chat(big, { "x-cusp-approval": id }), 403, "approval_invalid", "approval_above_micro");
    assert.equal((await call(owner, `/v1/approvals/${id}/approve`, { method: "POST" })).status, 200);
    await refused(await chat({ ...big, temperature: 0.1 }, { "x-cusp-approval": id }), 403, "approval_invalid", "approval_above_micro");
    const approved = await chat(big, { "x-cusp-approval": id });
    assert.equal(approved.status, 200, await approved.clone().text());
    await refused(await chat(big, { "x-cusp-approval": id }), 403, "approval_invalid", "approval_above_micro");
    assert.equal(((await (await call(agent.key, `/v1/approvals/${id}`)).json()) as { status: string }).status, "used");
    step("approval above the threshold: asked, approved by the owner, used once for that body", { approval: id });

    // Rate limit.
    await edit({ approval_above_micro: null, rate_limit_per_min: 1 });
    await new Promise((r) => setTimeout(r, 200));
    const rl = await chat({});
    const limited = rl.status === 200 ? await chat({}) : rl;
    const rlErr = await refused(limited, 429, "agent_rate_limit", "rate_limit_per_min");
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    step("rate limit", { retry_after_s: rlErr.retry_after_s });
    await edit({ rate_limit_per_min: null });

    // Pause, then resume; the account's stop, then resume; expiry; revoke.
    const pausedView = await edit({ paused: true });
    assert.equal(pausedView.paused, true);
    await refused(await chat({}), 403, "agent_paused", "paused");
    await edit({ paused: false });
    assert.equal((await chat({})).status, 200, "resumed");
    assert.equal((await call(owner, "/v1/agents/stop", { method: "POST" })).status, 200);
    await refused(await chat({}), 403, "agents_stopped", "agents_stopped");
    const listed = (await (await call(owner, "/v1/keys")).json()) as { agents_stopped_at: number | null };
    assert.ok(listed.agents_stopped_at);
    assert.equal((await call(owner, "/v1/agents/resume", { method: "POST" })).status, 200);
    assert.equal((await chat({})).status, 200, "all agents resumed");
    await edit({ expires_at: Date.now() + 1500 });
    await new Promise((r) => setTimeout(r, 1700));
    await refused(await chat({}), 403, "agent_expired", "expires_at");
    await edit({ expires_at: null });
    step("pause, stop-all, expiry: each refuses and each lifts", true);

    // Caps: total cap below what was spent.
    const spentNow = (await balance()).spentMicro;
    await edit({ total_cap_micro: spentNow });
    await refused(await chat({}), 403, "key_total_cap", "total_cap_micro");
    await edit({ total_cap_micro: null, daily_cap_micro: "1" });
    await refused(await chat({}), 429, "key_spend_cap", "daily_cap_micro");
    await edit({ daily_cap_micro: null });
    step("total and daily caps", true);

    // The spend log has every request and every refusal.
    await new Promise((r) => setTimeout(r, 2500));
    const log = (await (await call(owner, `/v1/keys/${agent.prefix}/activity?limit=200`)).json()) as { key: { spent_total_micro: string; refusals_today: number }; requests: { status: string; billed_micro: string; receipt_hash: string | null }[]; refusals: { code: string; rule: string | null }[]; approvals: { status: string }[] };
    const loggedCodes = new Set(log.refusals.map((r) => r.code));
    for (const r of refusals) assert.ok(loggedCodes.has(r.code as string), `refusal ${r.code} is in the log`);
    const billed = log.requests.reduce((n, r) => n + BigInt(r.billed_micro), 0n);
    assert.equal(billed.toString(), log.key.spent_total_micro, "the log adds up to what the agent spent");
    assert.ok(log.requests.every((r) => r.status !== "ok" || r.receipt_hash), "every answered request has its receipt hash");
    assert.deepEqual(log.approvals.map((a) => a.status), ["used"]);
    step("spend log", { requests: log.requests.length, billedMicro: billed.toString(), refusals: log.refusals.map((r) => `${r.code}/${r.rule}`), refusalsToday: log.key.refusals_today });

    // Revoke is the kill switch.
    assert.equal((await call(owner, `/v1/keys/${agent.prefix}`, { method: "DELETE" })).status, 200);
    assert.equal((await chat({})).status, 401);
    assert.equal((await balance()).heldMicro, "0");
    step("revoked: the key is dead", true);
  } catch (e) {
    console.error(devLog.slice(-4000));
    throw e;
  } finally {
    for (const n of nodes) n.close();
    dev.kill("SIGINT");
    results.finishedAt = new Date().toISOString();
    if (process.env.CUSP_E2E_OUT) writeFileSync(process.env.CUSP_E2E_OUT, JSON.stringify(results, null, 2));
  }
}

main().then(
  () => {
    console.log("agent wallets e2e: all checks passed");
    process.exit(0);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
