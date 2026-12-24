/**
 * Local end-to-end run of the gateway: `wrangler dev` (Workers runtime, Durable Objects, local D1), simulated
 * provider nodes over the real WebSocket protocol, wallet sign-in, an API key, and the OpenAI SDK as the client.
 *
 *   npm run e2e:local                      # stub engine
 *   CUSP_E2E_ENGINE=http://127.0.0.1:8080 CUSP_E2E_ENGINE_MODEL=qwen3-8b npm run e2e:local   # a real llama-server
 *   CUSP_E2E_OUT=/path/result.json         # where to write the summary
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";
import OpenAI from "openai";

import { CuspApi } from "@cusp/sdk/api";
import { encodeBase58 } from "@cusp/sdk/base58";
import { receiptV1Hash, seedFromSecretKey, verifyCountersignature, verifyReceiptV1, type Countersignature, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { signRequest } from "../../src/payments/request-auth";
import { verifierAuthMessage } from "../../src/verifier/routes";
import { verifyReceiptProof } from "../../src/anchor/receipts";
import { startSimNode } from "./node-sim";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.CUSP_E2E_PORT ?? 18787);
const BASE = `http://127.0.0.1:${PORT}`;
const ENGINE = process.env.CUSP_E2E_ENGINE ?? "stub";
const ENGINE_MODEL = process.env.CUSP_E2E_ENGINE_MODEL ?? "stub";
/** Small starter credit so the 402 path is reachable: 16,000 output tokens at $0.15/1M plus fees is about 2,472 micro-USDC. */
const STARTER = "2000";
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const GPT_OSS = "8440b4a9771dbc1c0a101e1eb197a68a1fd76d049f35abd05c4067d11cec5425";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** CUSP_E2E_VERBOSE=1 prints each step's evidence (answer text, receipt, checks) under its line. */
const VERBOSE = process.env.CUSP_E2E_VERBOSE === "1";
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), engine: ENGINE };
const step = (name: string, v: unknown) => {
  results[name] = v;
  console.log(`✓ ${name}`);
  if (VERBOSE) console.log(`  ${JSON.stringify(v, null, 2).replace(/\n/g, "\n  ")}`);
};

async function waitFor(url: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function main(): Promise<void> {
  // Another gateway on this port would answer instead of ours (other worktrees run the same e2e): refuse to start.
  const taken = await fetch(`${BASE}/`).then(() => true, () => false);
  if (taken) throw new Error(`port ${PORT} is already in use; set CUSP_E2E_PORT to a free port`);
  const persist = mkdtempSync(join(tmpdir(), "cusp-api-e2e-"));
  const gatewaySeed = Keypair.generate().secretKey.slice(0, 32);
  // A router key apart from the gateway key, as deployed: nodes must be told the key their leg-2 vouchers come from.
  const router = Keypair.generate();
  const house = Keypair.generate();
  const houseNode = Keypair.generate();
  const verifier = Keypair.generate();
  const coldNode = Keypair.generate();
  const affinity = Keypair.generate();
  const affA = Keypair.generate();
  const affB = Keypair.generate();
  const tamperer = Keypair.generate();
  const tampererNode = Keypair.generate();
  const stranger = Keypair.generate();
  const wallet = Keypair.generate();
  const offer = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 };
  const GEMMA = "49c12d75d429c62b6d4e072d4ad628f4b78444d39b61acb23969a6a8ec0da541";
  const houseProviders = [
    { provider: affinity.publicKey.toBase58(), name: "cusp-affinity", operator: "cusp", status: "active", signers: [affA.publicKey.toBase58(), affB.publicKey.toBase58()], offers: { "google/gemma-4-26b-a4b-it": offer } },
    { provider: house.publicKey.toBase58(), name: "cusp-house", operator: "cusp", status: "active", signers: [houseNode.publicKey.toBase58(), coldNode.publicKey.toBase58()], offers: { "qwen/qwen3-8b": offer, "openai/gpt-oss-20b": offer } },
    { provider: tamperer.publicKey.toBase58(), name: "tamperer", operator: "independent", status: "probation", signers: [tampererNode.publicKey.toBase58()], offers: { "qwen/qwen3-8b": offer } },
  ];

  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);

  // A provider the program knows, with an offer for a file outside the catalogue, as the chain sync would store it.
  const ada = Keypair.generate();
  const adaNode = Keypair.generate();
  const bobNode = Keypair.generate();
  const bob = Keypair.generate();
  const FILE = "ab".repeat(32);
  const chainRow = (p: Keypair, signer: Keypair) => `('${p.publicKey.toBase58()}', 'home box', 'registered', '10000000', '${JSON.stringify([signer.publicKey.toBase58()])}', '${JSON.stringify({ [`root:${FILE}`]: { ...offer, manifestRoot: FILE } })}', 1)`;
  const seeded = spawnSync("npx", ["wrangler", "d1", "execute", "cusp-api", "--local", "--persist-to", persist, "--command", `INSERT INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES ${chainRow(ada, adaNode)}, ${chainRow(bob, bobNode)}`], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr || seeded.stdout}`);

  const vars = { STARTER_CREDIT_MICRO: STARTER, GATEWAY_KEY: hex(gatewaySeed), ROUTER_KEY: hex(router.secretKey.slice(0, 32)), SESSION_SECRET: hex(Keypair.generate().secretKey.slice(0, 32)), ADMIN_TOKEN: "e2e-admin", HOUSE_PROVIDERS: JSON.stringify(houseProviders), VERIFIER_KEYS: verifier.publicKey.toBase58(), FIRST_TOKEN_TIMEOUT_MS: "8000", LIST_AUTO_MODEL: "1" };
  const dev: ChildProcess = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let devLog = "";
  dev.stdout?.on("data", (d) => (devLog += d));
  dev.stderr?.on("data", (d) => (devLog += d));
  const nodes: { close(): void }[] = [];
  try {
    await waitFor(`${BASE}/`, 90_000);
    step("gateway up", (await (await fetch(`${BASE}/`)).json()) as unknown);

    const wsBase = BASE.replace("http", "ws");
    const engine = ENGINE;
    const hn = startSimNode({ gateway: wsBase, key: seedFromSecretKey(houseNode.secretKey), provider: house.publicKey.toBase58(), engine, models: [{ id: "qwen/qwen3-8b", engineModel: ENGINE_MODEL, manifestRoot: QWEN8B_Q4, quantization: "int4" }], gpuClass: "apple-m5-24gb", capacity: 2 });
    const tn = startSimNode({ gateway: wsBase, key: seedFromSecretKey(tampererNode.secretKey), provider: tamperer.publicKey.toBase58(), engine: "stub", models: [{ id: "qwen/qwen3-8b", engineModel: "stub", manifestRoot: QWEN8B_Q4, quantization: "int4" }], tamper: "usage" });
    const sn = startSimNode({ gateway: wsBase, key: seedFromSecretKey(stranger.secretKey), provider: stranger.publicKey.toBase58(), engine: "stub", models: [{ id: "qwen/qwen3-8b", engineModel: "stub", manifestRoot: QWEN8B_Q4, quantization: "int4" }] });
    nodes.push(hn, tn, sn);
    const [w1, w2, w3] = await Promise.all([hn.welcomed, tn.welcomed, sn.welcomed]);
    assert.equal(w1.status, "active");
    assert.equal(w2.status, "probation");
    assert.equal(w3.status, "unregistered");
    assert.equal(w1.gateway, router.publicKey.toBase58(), "welcome names the leg-2 voucher signer");
    step("nodes connected", { house: w1.status, tamperer: w2.status, stranger: w3.status, voucherSigner: "router key" });

    const eps = (await (await fetch(`${BASE}/v1/models/qwen/qwen3-8b/endpoints`)).json()) as { data: { name: string; routable: boolean; reason: string | null }[] };
    const strangerEp = eps.data.find((e) => e.name.startsWith("node "));
    assert.equal(eps.data.filter((e) => e.routable).length, 2);
    assert.equal(strangerEp?.routable, false);
    step("directory", eps.data.map((e) => ({ name: e.name, routable: e.routable, reason: e.reason })));

    // Wallet sign-in: challenge, wallet signature, session; starter credits granted.
    const ch = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet: wallet.publicKey.toBase58() }) })).json()) as { message: string; token: string };
    const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), wallet.secretKey.slice(0, 32)));
    const signin = (await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) })).json()) as { session: string; balance: { creditsMicro: string } };
    assert.equal(signin.balance.creditsMicro, STARTER);
    const keyRes = (await (await fetch(`${BASE}/v1/keys`, { method: "POST", headers: { authorization: `Bearer ${signin.session}` }, body: JSON.stringify({ name: "e2e" }) })).json()) as { key: string };
    assert.match(keyRes.key, /^cusp_sk_/);
    step("sign-in and key", { credits: signin.balance.creditsMicro });

    // Security: replayed sign-in, sign-out, bounded bodies, CORS and headers, on the real runtime.
    const authed = (token: string, path: string, init: RequestInit = {}) => fetch(`${BASE}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) } });
    const replayed = await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) });
    assert.equal(replayed.status, 401, "a used challenge opens no second session");
    const chunks = (n: number) => new ReadableStream<Uint8Array>({ pull: (c) => (n-- > 0 ? c.enqueue(new Uint8Array(65_536).fill(32)) : c.close()) });
    const big = await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: chunks(20), duplex: "half" } as RequestInit);
    assert.equal(big.status, 413, "a chunked body is bounded too");
    const evil = await fetch(`${BASE}/v1/keys`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    assert.equal(evil.headers.get("access-control-allow-origin"), null);
    const own = await fetch(`${BASE}/v1/keys`, { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-method": "DELETE" } });
    assert.equal(own.headers.get("access-control-allow-origin"), "http://localhost:3000");
    const anyPage = await fetch(`${BASE}/v1/models`, { headers: { origin: "https://any.example" } });
    assert.equal(anyPage.headers.get("access-control-allow-origin"), "*");
    assert.equal(anyPage.headers.get("x-content-type-options"), "nosniff");
    assert.match(anyPage.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const page = await fetch(`${BASE}/playground`);
    const pageNonce = /<script nonce="([^"]+)">/.exec(await page.text())?.[1];
    assert.ok(pageNonce && page.headers.get("content-security-policy")?.includes(`'nonce-${pageNonce}'`));
    assert.equal((await authed(signin.session, "/v1/account/usage?limit=-1")).status, 400);
    assert.equal((await authed(signin.session, "/v1/account/usage?limit=x")).status, 400);
    assert.equal((await authed("e2e-admi", "/v1/admin/credits", { method: "POST", body: "{}" })).status, 401);
    assert.equal((await authed("e2e-admin", "/v1/admin/credits", { method: "POST", body: "not json" })).status, 400);
    // Sign-out ends the session everywhere; a new sign-in works.
    const throwaway = Keypair.generate();
    const signIn = async () => {
      const x = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet: throwaway.publicKey.toBase58() }) })).json()) as { message: string; token: string };
      const g = encodeBase58(ed25519.sign(new TextEncoder().encode(x.message), throwaway.secretKey.slice(0, 32)));
      return ((await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", headers: { "cf-connecting-ip": "2001:db8::1" }, body: JSON.stringify({ ...x, signature: g }) })).json()) as { session: string }).session;
    };
    const s1 = await signIn();
    // A key with its own cap refuses a request that could pass it, before any node is asked.
    const cappedKey = (await (await authed(s1, "/v1/keys", { method: "POST", body: JSON.stringify({ name: "capped", daily_cap_micro: "1" }) })).json()) as { key: string; daily_cap_micro: string };
    assert.equal(cappedKey.daily_cap_micro, "1");
    const over = await authed(cappedKey.key, "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "qwen/qwen3-8b", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }) });
    assert.deepEqual([over.status, ((await over.json()) as { error: { code: string } }).error.code], [429, "key_spend_cap"]);
    // Key rules: what the key may not do is refused by name, before any node is asked; an edit applies at once here.
    const refusedBy = async (key: string, model: string) => {
      const r = await authed(key, "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model, max_tokens: 100, messages: [{ role: "user", content: "hi" }] }) });
      return [r.status, ((await r.json()) as { error?: { code: string } }).error?.code ?? null];
    };
    const edit = async (prefix: string, body: unknown) => authed(s1, `/v1/keys/${prefix}`, { method: "PATCH", body: JSON.stringify(body) });
    const ruled = (await (await authed(s1, "/v1/keys", { method: "POST", body: JSON.stringify({ name: "ruled", total_cap_micro: "1", allowed_models: ["qwen/qwen3-8b"], max_price: { completion: 0.01 } }) })).json()) as { key: string; prefix: string };
    assert.deepEqual(await refusedBy(ruled.key, "google/gemma-4-26b-a4b-it"), [403, "model_not_allowed"]);
    assert.deepEqual(await refusedBy(ruled.key, "qwen/qwen3-8b"), [403, "price_above_key_limit"]);
    assert.equal((await edit(ruled.prefix, { max_price: null })).status, 200);
    assert.deepEqual(await refusedBy(ruled.key, "qwen/qwen3-8b"), [403, "key_total_cap"]);
    assert.equal((await edit(ruled.prefix, { allowed_models: ["nope/nope"] })).status, 400);
    assert.equal((await edit("cusp_sk_nobody", { name: "x" })).status, 404);
    assert.equal((await authed(ruled.key, `/v1/keys/${ruled.prefix}`, { method: "PATCH", body: JSON.stringify({ total_cap_micro: null }) })).status, 401, "a key cannot change its own rules");
    const keyRows = async () => ((await (await authed(s1, "/v1/keys")).json()) as { data: { name: string; last_used_at: number | null }[] }).data;
    let used = (await keyRows()).find((k) => k.name === "capped")!.last_used_at;
    for (let i = 0; i < 20 && !used; i++) (await new Promise((r) => setTimeout(r, 100)), (used = (await keyRows()).find((k) => k.name === "capped")!.last_used_at));
    assert.ok(used && Date.now() - used < 60_000, "a used key says when it was last used");
    assert.equal((await authed(s1, "/v1/auth/signout", { method: "POST" })).status, 200);
    assert.equal((await authed(s1, "/v1/keys")).status, 401);
    assert.equal((await authed(await signIn(), "/v1/keys")).status, 200);
    step("security: replay, sign-out, body limits, CORS, headers, key caps", true);

    // Starter credits go to the first 3 new wallets per network per day; the 4th signs in with none.
    const signinOnce = async () => {
      const w = Keypair.generate();
      const c2 = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet: w.publicKey.toBase58() }) })).json()) as { message: string; token: string };
      const sg = encodeBase58(ed25519.sign(new TextEncoder().encode(c2.message), w.secretKey.slice(0, 32)));
      return (await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...c2, signature: sg }) })).json()) as { starter: string; session: string; balance: { creditsMicro: string } };
    };
    const extra = [await signinOnce(), await signinOnce(), await signinOnce()];
    assert.deepEqual(extra.map((x) => x.starter), ["granted", "granted", "limited"]);
    assert.equal(extra[2]!.balance.creditsMicro, "0");
    step("starter credits limited per network", extra.map((x) => x.starter));

    // The wallet that got no starter credits tops up from the faucet, once a day.
    const claim = await authed(extra[2]!.session, "/v1/credits/faucet", { method: "POST" });
    assert.equal(claim.status, 200);
    const claimed = (await claim.json()) as { grantedMicro: string; balance: { creditsMicro: string } };
    assert.ok(BigInt(claimed.grantedMicro) > 0n);
    assert.equal(claimed.balance.creditsMicro, claimed.grantedMicro);
    const twice = await authed(extra[2]!.session, "/v1/credits/faucet", { method: "POST" });
    assert.deepEqual([twice.status, ((await twice.json()) as { error: { code: string } }).error.code], [429, "faucet_wallet_limit"]);
    assert.equal((await fetch(`${BASE}/v1/credits/faucet`, { method: "POST" })).status, 401, "the faucet needs a wallet session");
    step("faucet tops up an empty wallet once a day", claimed.grantedMicro);

    const client = new OpenAI({ apiKey: keyRes.key, baseURL: `${BASE}/v1` });
    const prompt = "Say hello to CUSP in five words. /no_think";

    // Streaming, routed to the house node only.
    const stream = await client.chat.completions.create({ model: "qwen/qwen3-8b", messages: [{ role: "user", content: prompt }], stream: true, max_tokens: 64, provider: { only: ["cusp-house"] } } as never);
    let text = "";
    type Meta = { receipt: SignedReceiptV1; countersignature: Countersignature; costMicro: string; checks: { name: string; ok: boolean }[] };
    let found: Meta | null = null;
    for await (const chunk of stream as unknown as AsyncIterable<{ choices: { delta?: { content?: string } }[]; cusp?: Meta }>) {
      text += chunk.choices[0]?.delta?.content ?? "";
      if (chunk.cusp) found = chunk.cusp;
    }
    assert.ok(text.length > 0, "streamed some text");
    assert.ok(found, "final chunk carries cusp metadata");
    const meta: Meta = found;
    const v = verifyReceiptV1(meta.receipt, { registeredSigners: [houseNode.publicKey.toBase58()], model: "qwen/qwen3-8b", manifestRoot: QWEN8B_Q4 });
    assert.equal(v.ok, true, JSON.stringify(v.checks));
    assert.equal(verifyCountersignature(meta.countersignature), true);
    assert.equal(meta.countersignature.receiptHash, receiptV1Hash(meta.receipt.receipt));
    assert.ok(BigInt(meta.costMicro) > 0n);
    step("stream with verified receipt", {
      prompt,
      answer: text,
      costMicroUsdc: meta.costMicro,
      gatewayChecks: meta.checks,
      clientSideVerification: v.checks,
      receipt: meta.receipt,
      countersignature: meta.countersignature,
    });

    // Non-streaming.
    const full = (await client.chat.completions.create({ model: "qwen3-8b", messages: [{ role: "user", content: prompt }], max_tokens: 32, provider: { only: ["cusp-house"] } } as never)) as unknown as { choices: { message: { content: string } }[]; usage: { completion_tokens: number }; cusp: { receipt: SignedReceiptV1; costMicro: string } };
    assert.ok(full.choices[0]!.message.content.length > 0);
    assert.equal(verifyReceiptV1(full.cusp.receipt).ok, true);
    step("non-stream", { content: full.choices[0]!.message.content, costMicro: full.cusp.costMicro });

    // A provider that over-reports usage in its receipt: not billed, checks name the fault.
    const bad = (await client.chat.completions.create({ model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi there" }], max_tokens: 16, provider: { only: ["tamperer"] } } as never)) as unknown as { cusp: { costMicro: string; tier: string; checks: { name: string; ok: boolean }[] } };
    assert.equal(bad.cusp.costMicro, "0");
    assert.equal(bad.cusp.tier, "none");
    const failed = bad.cusp.checks.filter((c) => !c.ok).map((c) => c.name);
    assert.ok(failed.includes("usage matches stream"), JSON.stringify(failed));
    step("tampered receipt not billed", { failed });

    // Unknown model, no provider, payment required.
    await assert.rejects(client.chat.completions.create({ model: "nope/nope", messages: [{ role: "user", content: "x" }] }), (e: { status?: number }) => e.status === 404);
    await assert.rejects(client.chat.completions.create({ model: "openai/gpt-oss-20b", messages: [{ role: "user", content: "x" }], fallbacks: false } as never), (e: { status?: number }) => e.status === 503);
    await assert.rejects(client.chat.completions.create({ model: "qwen/qwen3-8b", messages: [{ role: "user", content: "x" }], max_tokens: 16000 }), (e: { status?: number }) => e.status === 402);
    await assert.rejects(new OpenAI({ apiKey: "cusp_sk_invalidinvalidinvalidinvalidinv", baseURL: `${BASE}/v1` }).chat.completions.create({ model: "qwen/qwen3-8b", messages: [{ role: "user", content: "x" }] }), (e: { status?: number }) => e.status === 401);
    step("errors", { unknown: 404, none: 503, insufficient: 402, badKey: 401 });

    // Records: generation lookup, usage, balance.
    await new Promise((r) => setTimeout(r, 500));
    const gen = (await (await fetch(`${BASE}/v1/generation?id=${meta.receipt.receipt.requestId}`)).json()) as { status: string; receipt: SignedReceiptV1; timing: { queue_ms: number; ttft_ms: number; total_ms: number; gap_mean_ms: number | null } };
    assert.equal(gen.status, "ok");
    assert.equal(verifyReceiptV1(gen.receipt).ok, true);
    // The gateway's own timing: accepted, first token, last frame, in that order.
    assert.ok(gen.timing.queue_ms >= 0 && gen.timing.ttft_ms >= gen.timing.queue_ms && gen.timing.total_ms >= gen.timing.ttft_ms, JSON.stringify(gen.timing));
    const acct = (await (await fetch(`${BASE}/v1/account`, { headers: { authorization: `Bearer ${keyRes.key}` } })).json()) as { balance: { creditsMicro: string; spentMicro: string; heldMicro: string } };
    const usage = (await (await fetch(`${BASE}/v1/account/usage`, { headers: { authorization: `Bearer ${keyRes.key}` } })).json()) as { data: { status: string; billed_micro: string }[] };
    const billed = usage.data.reduce((s, r) => s + BigInt(r.billed_micro), 0n);
    assert.equal(BigInt(acct.balance.spentMicro), billed);
    assert.equal(BigInt(acct.balance.creditsMicro) + billed, BigInt(STARTER));
    assert.equal(acct.balance.heldMicro, "0");
    step("records and balance", { balance: acct.balance, requests: usage.data.map((r) => r.status) });

    // Leg 2: the house provider was credited its share of each checked response; the tamperer's fault was withheld.
    // GET /v1/node/vouchers is signed with x-cusp-auth by one of the provider's receipt keys.
    const vouchers = async (provider: Keypair, receiptKey: Keypair) => {
      const owner = provider.publicKey.toBase58();
      const auth = signRequest(seedFromSecretKey(receiptKey.secretKey), { method: "GET", path: "/v1/node/vouchers", owner, channel: null, body: "" });
      return fetch(`${BASE}/v1/node/vouchers?provider=${owner}`, { headers: { "x-cusp-auth": auth } });
    };
    const unsigned = await fetch(`${BASE}/v1/node/vouchers?provider=${house.publicKey.toBase58()}`);
    assert.equal(unsigned.status, 401);
    const wrongKey = await vouchers(house, tampererNode);
    assert.equal(wrongKey.status, 403);
    const leg2 = (await (await vouchers(house, houseNode)).json()) as { ledger: { owedMicro: string; credits: number; withholds: number } };
    const bad2 = (await (await vouchers(tamperer, tampererNode)).json()) as { ledger: { owedMicro: string; withholds: number } };
    assert.ok(BigInt(leg2.ledger.owedMicro) > 0n, JSON.stringify(leg2));
    assert.equal(leg2.ledger.credits, 2);
    assert.equal(bad2.ledger.owedMicro, "0");
    assert.equal(bad2.ledger.withholds, 1);
    step("provider earnings (leg 2)", { house: leg2.ledger, tamperer: bad2.ledger });

    // The verifier reads the feed and posts reports with its own key; admission and activity are public reads.
    const vseed = verifier.secretKey.slice(0, 32);
    const vcall = (method: string, pathQ: string, body = "") => {
      const ts = Math.floor(Date.now() / 1000);
      const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
      const sig = hex(ed25519.sign(verifierAuthMessage(method, pathQ, ts, nonce, body), vseed));
      const auth = `v1 signer=${verifier.publicKey.toBase58()} ts=${ts} nonce=${nonce} sig=${sig}`;
      return fetch(`${BASE}${pathQ}`, { method, headers: { "x-cusp-verifier": auth, "content-type": "application/json" }, ...(body ? { body } : {}) });
    };
    assert.equal((await fetch(`${BASE}/v1/verifier/feed`)).status, 401);
    type Feed = { records: { requestId: string; provider: string; status: string; manifestRoot: string; request: { messages: unknown[] } | null; response: { content: string | null } | null; receipt: unknown; offer: { feeBps: number } | null }[]; next: string };
    const feed = (await (await vcall("GET", "/v1/verifier/feed?limit=50")).json()) as Feed;
    const okRec = feed.records.find((r) => r.status === "ok" && r.provider === house.publicKey.toBase58());
    assert.ok(okRec && okRec.request?.messages.length && okRec.response?.content && okRec.receipt && okRec.manifestRoot && okRec.offer?.feeBps === 300, JSON.stringify(feed.records[0]));
    const page2 = (await (await vcall("GET", `/v1/verifier/feed?after=${feed.next}`)).json()) as Feed;
    assert.ok(page2.records.every((r) => !feed.records.some((f) => f.requestId === r.requestId)));
    const admission = { kind: "admission", id: `adm-${house.publicKey.toBase58()}-1`, at: Date.now(), provider: house.publicKey.toBase58(), signer: houseNode.publicKey.toBase58(), model: "qwen/qwen3-8b", manifestRoot: okRec.manifestRoot, passed: true, checks: [{ name: "manifest", ok: true }] };
    const reportsBody = JSON.stringify({ items: [admission] });
    assert.deepEqual(await (await vcall("POST", "/v1/verifier/reports", reportsBody)).json(), { accepted: 1, applied: 0 });
    assert.deepEqual(await (await vcall("POST", "/v1/verifier/reports", reportsBody)).json(), { accepted: 0, applied: 0 }, "idempotent by id");
    const adm = (await (await fetch(`${BASE}/v1/node/admission?provider=${house.publicKey.toBase58()}`)).json()) as { reports: { passed: boolean; model: string }[] };
    assert.equal(adm.reports.length, 1);
    assert.equal(adm.reports[0]!.passed, true);
    // A recount that disallowed usage: the buyer gets it back, the provider gives back its share (clawback). Never more
    // than the request moved, and once per request, so a stolen verifier key cannot mint credits.
    const before = (await (await fetch(`${BASE}/v1/account`, { headers: { authorization: `Bearer ${keyRes.key}` } })).json()) as { balance: { creditsMicro: string } };
    const credit = { kind: "credit", id: `cr-${okRec.requestId}`, at: Date.now(), requestId: okRec.requestId, buyer: "x", provider: house.publicKey.toBase58(), buyerMicro: "999999", providerMicro: "999999", reason: "usage_over_report", disallowed: { prompt: 0, completion: 1 } };
    assert.deepEqual(await (await vcall("POST", "/v1/verifier/reports", JSON.stringify({ items: [credit] }))).json(), { accepted: 1, applied: 1 });
    assert.deepEqual(await (await vcall("POST", "/v1/verifier/reports", JSON.stringify({ items: [{ ...credit, id: `cr2-${okRec.requestId}` }] }))).json(), { accepted: 1, applied: 0 }, "one correction per request");
    const moved = (await (await fetch(`${BASE}/v1/account/usage`, { headers: { authorization: `Bearer ${keyRes.key}` } })).json()) as { data: { id: string; billed_micro: string }[] };
    const billedMicro = BigInt(moved.data.find((r) => r.id === okRec.requestId)!.billed_micro);
    const after = (await (await fetch(`${BASE}/v1/account`, { headers: { authorization: `Bearer ${keyRes.key}` } })).json()) as { balance: { creditsMicro: string } };
    assert.equal(BigInt(after.balance.creditsMicro) - BigInt(before.balance.creditsMicro), billedMicro);
    type Activity = { nodes: { node: string; connected: boolean; models: string[]; phase: string }[]; hours: { requests: number }[]; errors: unknown[]; earnings: { week_micro: string; withheld_micro: string } };
    const act = (await (await fetch(`${BASE}/v1/providers/${house.publicKey.toBase58()}/activity`)).json()) as Activity;
    assert.equal(act.hours.length, 24);
    assert.ok(act.nodes.some((n) => n.node === houseNode.publicKey.toBase58() && n.connected), JSON.stringify(act.nodes));
    assert.ok(act.hours.reduce((a, h) => a + h.requests, 0) >= 2 && BigInt(act.earnings.week_micro) > 0n, JSON.stringify(act.earnings));
    assert.ok(BigInt(act.earnings.withheld_micro) > 0n && BigInt(act.earnings.withheld_micro) <= billedMicro, act.earnings.withheld_micro);
    // The dashboard's poll: a few rows, never cached, with a `rev` that moves when the provider's pages would.
    type Live = { rev: string; registered: boolean; nodes: { node: string; connected: boolean; phase: string; routes: { routable: boolean }[] }[]; last_request_at: number | null; admission_at: number | null; earnings: { earned_micro: string } };
    const liveOf = async (p: Keypair) => {
      const r = await fetch(`${BASE}/v1/providers/${p.publicKey.toBase58()}/live`);
      assert.deepEqual([r.status, r.headers.get("cache-control")], [200, "no-store"]);
      return (await r.json()) as Live;
    };
    const live1 = await liveOf(house);
    assert.ok(live1.nodes[0]!.connected && live1.nodes[0]!.routes[0]!.routable && live1.last_request_at && live1.admission_at && BigInt(live1.earnings.earned_micro) > 0n, JSON.stringify(live1));
    assert.equal((await liveOf(house)).rev, live1.rev, "nothing happened, so rev holds");
    await client.chat.completions.create({ model: "qwen/qwen3-8b", messages: [{ role: "user", content: "one more" }], max_tokens: 8, provider: { only: ["cusp-house"] } } as never);
    await new Promise((r) => setTimeout(r, 300));
    assert.notEqual((await liveOf(house)).rev, live1.rev, "a served request moves rev");
    const nobody = await liveOf(Keypair.generate());
    assert.deepEqual([nobody.registered, nobody.nodes.length], [false, 0], "an address nobody serves is an empty answer, not an error");
    assert.equal((await fetch(`${BASE}/v1/providers/nope/live`)).status, 400);
    step("verifier feed, reports, admission and activity", { feed: feed.records.length, admission: adm.reports[0]!.passed, activity: { nodes: act.nodes.length, earnings: act.earnings.week_micro } });

    // Hourly receipts anchor: run as if two hours later; with no operator key here the root is recorded, not posted.
    const ran = (await (await fetch(`${BASE}/v1/admin/anchors/run`, { method: "POST", headers: { authorization: "Bearer e2e-admin", "content-type": "application/json" }, body: JSON.stringify({ now: Date.now() + 2 * 3_600_000 }) })).json()) as { data: { epoch: number; count: number; root: string | null; signature: string | null }[] };
    const hour = ran.data.find((a) => a.count > 0);
    assert.ok(hour && hour.root && hour.signature === null, JSON.stringify(ran));
    const list = (await (await fetch(`${BASE}/v1/anchors`)).json()) as { data: { epoch: number; leaves_hash: string; root: string; count: number }[] };
    const row = list.data.find((a) => a.epoch === hour.epoch)!;
    const fileBytes = new Uint8Array(await (await fetch(`${BASE}/v1/anchors/receipts/${hour.epoch}.json`)).arrayBuffer());
    assert.equal(Buffer.from(await crypto.subtle.digest("SHA-256", fileBytes)).toString("hex"), row.leaves_hash);
    const g = (await (await fetch(`${BASE}/v1/generation?id=${okRec.requestId}`)).json()) as { receipt: SignedReceiptV1; anchor: { root: string; proof: string[] } | null };
    assert.ok(g.anchor && verifyReceiptProof(g.anchor.root, receiptV1Hash(g.receipt.receipt), g.anchor.proof), JSON.stringify(g.anchor));
    step("hourly receipts anchor", { epoch: hour.epoch, receipts: hour.count, root: hour.root!.slice(0, 16) });

    // The network ledger the app's Network page reads.
    const ledgerRes = await fetch(`${BASE}/v1/network/ledger`);
    assert.equal(ledgerRes.status, 200);
    const ledgerJson = (await ledgerRes.json()) as { anchors: unknown[]; settlements: unknown[]; open_channels: { leg1: number; leg2: number }; totals: { settled_micro: string; dev_vaults_micro: string; fees_micro: string } };
    assert.ok(Array.isArray(ledgerJson.anchors) && Array.isArray(ledgerJson.settlements));
    assert.equal(typeof ledgerJson.open_channels.leg1, "number");
    assert.ok(BigInt(ledgerJson.totals.fees_micro) > 0n, "paid requests leave CUSP fees in the ledger");
    step("network ledger", { anchors: ledgerJson.anchors.length, totals: ledgerJson.totals });

    const models = (await (await fetch(`${BASE}/v1/models`)).json()) as { data: { id: string; cusp: { endpoints: number } }[] };
    const status = (await (await fetch(`${BASE}/v1/status`)).json()) as { status: string; components: Record<string, string> };
    assert.equal(models.data.find((m) => m.id === "qwen/qwen3-8b")?.cusp.endpoints, 2);
    assert.equal(status.status, "operational");
    // No Solana RPC or payment keys in this stack: credits only, and no root has been posted.
    assert.deepEqual([status.components.payments, status.components.anchoring], ["credits", "not yet live"]);
    step("catalogue and status", { qwenEndpoints: 2, status: status.status, payments: status.components.payments, anchoring: status.components.anchoring });

    // A node that is still loading is listed, never routed; it serves once ready and stops when it drains.
    const cn = startSimNode({ gateway: wsBase, key: seedFromSecretKey(coldNode.secretKey), provider: house.publicKey.toBase58(), engine: "stub", engineName: "ollama", models: [{ id: "openai/gpt-oss-20b", engineModel: "stub", manifestRoot: GPT_OSS, quantization: "mxfp4" }], phase: "loading", coldStartMs: 90_000 });
    nodes.push(cn);
    await cn.welcomed;
    const askOss = () => fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${keyRes.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "openai/gpt-oss-20b", messages: [{ role: "user", content: "cold" }], max_tokens: 8, fallbacks: false }) });
    const ossRow = async () => ((await (await fetch(`${BASE}/v1/models/openai/gpt-oss-20b/endpoints`)).json()) as { data: { phase: string; routable: boolean; reason: string | null; cold_start_ms: number | null }[] }).data[0];
    /** The directory is cached for 3 s per isolate, so a phase change may take that long to reach routing. */
    const settle = async (want: number) => {
      for (let i = 0; i < 20; i++) {
        const r = await askOss();
        if (r.status === want) return r;
        await r.body?.cancel();
        await new Promise((d) => setTimeout(d, 500));
      }
      throw new Error(`gpt-oss never answered ${want}`);
    };
    await new Promise((r) => setTimeout(r, 300));
    const loadingRow = await ossRow();
    assert.deepEqual({ phase: loadingRow?.phase, routable: loadingRow?.routable, cold: loadingRow?.cold_start_ms }, { phase: "loading", routable: false, cold: 90_000 });
    const cold = await askOss();
    const coldBody = (await cold.json()) as { error: { code: string; message: string; retry_after_s: number } };
    assert.equal(cold.status, 503);
    assert.equal(cold.headers.get("retry-after"), String(coldBody.error.retry_after_s));
    assert.ok(coldBody.error.retry_after_s > 60 && coldBody.error.retry_after_s <= 90, JSON.stringify(coldBody));
    assert.equal(cn.served(), 0, "nothing was sent to the loading node");
    cn.setPhase("ready");
    await (await settle(200)).body?.cancel();
    const servedReady = cn.served();
    assert.ok(servedReady > 0);

    // The cron turns the refused requests into a plan and asks the Ollama node to keep the model loaded.
    const cron = await fetch(`${BASE}/cdn-cgi/local/scheduled`);
    assert.equal(cron.status, 200, await cron.text());
    const plan = (await (await fetch(`${BASE}/v1/capacity/openai/gpt-oss-20b`)).json()) as { desired_nodes: number; ready_nodes: number; cold_start_p50_ms: number };
    assert.ok(plan.desired_nodes >= 1);
    assert.equal(plan.ready_nodes, 1);
    assert.equal(plan.cold_start_p50_ms, 90_000);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(cn.warmed, ["openai/gpt-oss-20b"]);

    cn.setPhase("draining");
    await (await settle(503)).body?.cancel();
    step("loading and draining nodes are not routed", { loading: coldBody.error, servedOnceReady: servedReady, plan, warmed: cn.warmed });

    // Model fallback (docs/spec.md section 10): gpt-oss has no live node now, so the closest live model answers and says
    // so; its receipt names the model that ran.
    type Fell = { model: string; cusp: { model: string; requested_model: string; fallback_reason: string | null; receipt: SignedReceiptV1; costMicro: string }; error?: { code: string; message: string; live_models: string[] } };
    const chat = (body: Record<string, unknown>) => fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${keyRes.key}`, "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "route me" }], max_tokens: 8, provider: { only: ["cusp-house"] }, ...body }) });
    await new Promise((r) => setTimeout(r, 3_100)); // the directory cache
    const fellRes = await chat({ model: "openai/gpt-oss-20b" });
    const fell = (await fellRes.json()) as Fell;
    assert.equal(fellRes.status, 200, JSON.stringify(fell));
    assert.deepEqual([fell.model, fell.cusp.model, fell.cusp.receipt.receipt.model], Array(3).fill("qwen/qwen3-8b"));
    assert.deepEqual([fell.cusp.requested_model, fell.cusp.fallback_reason], ["openai/gpt-oss-20b", "openai/gpt-oss-20b has no live provider right now"]);
    assert.deepEqual([fellRes.headers.get("cusp-model"), fellRes.headers.get("cusp-requested-model"), fellRes.headers.get("cusp-fallback-reason")], ["qwen/qwen3-8b", "openai/gpt-oss-20b", fell.cusp.fallback_reason]);
    assert.equal(verifyReceiptV1(fell.cusp.receipt, { model: "qwen/qwen3-8b" }).ok, true);
    assert.ok(BigInt(fell.cusp.costMicro) > 0n);
    // The SDK checks a declared fallback against what the buyer sent, streaming too.
    const sdk = new CuspApi({ baseUrl: BASE, apiKey: keyRes.key });
    const ask = { messages: [{ role: "user" as const, content: "route me" }], max_tokens: 8, provider: { only: ["cusp-house"] } };
    const streamedFell = await sdk.chatStream({ model: "openai/gpt-oss-20b", ...ask });
    assert.equal(streamedFell.check.ok, true, JSON.stringify(streamedFell.check));
    assert.equal(streamedFell.chunks[0]?.model, "qwen/qwen3-8b");
    assert.equal(streamedFell.cusp?.requested_model, "openai/gpt-oss-20b");
    const listed = await sdk.chat({ model: "openai/gpt-oss-20b", models: ["google/gemma-4-26b-a4b-it", "qwen/qwen3-8b"], route: "fallback", fallbacks: false, ...ask });
    assert.deepEqual([listed.check.ok, listed.cusp?.model], [true, "qwen/qwen3-8b"], "a listed model answers even with fallbacks off");
    const auto = await sdk.chat({ model: "cusp/auto", ...ask });
    assert.deepEqual([auto.check.ok, auto.cusp?.model, auto.cusp?.requested_model, auto.cusp?.fallback_reason], [true, "qwen/qwen3-8b", "cusp/auto", null]);
    const direct = await sdk.chat({ model: "qwen/qwen3-8b", ...ask });
    assert.deepEqual([direct.cusp?.requested_model, direct.cusp?.fallback_reason, direct.headers.fallbackReason], ["qwen/qwen3-8b", null, null]);
    for (const off of [{ fallbacks: false }, { provider: { allow_fallbacks: false } }]) {
      const r = await chat({ model: "openai/gpt-oss-20b", ...off });
      const b = (await r.json()) as Fell;
      assert.deepEqual([r.status, b.error?.code, b.error?.live_models], [503, "no_provider_available", ["qwen/qwen3-8b"]]);
      assert.match(b.error!.message, /no provider can serve openai\/gpt-oss-20b right now \(no live provider\)\. Live now: qwen\/qwen3-8b\. .*turned model fallback off/);
    }
    assert.equal((await chat({ model: "openai/gpt-oss-20b", models: ["nope/nope"] })).status, 404);
    const autoRow = ((await (await fetch(`${BASE}/v1/models`)).json()) as { data: { id: string; cusp: { endpoints: number } }[] }).data.at(-1);
    assert.deepEqual([autoRow?.id, autoRow?.cusp.endpoints], ["cusp/auto", 2]);
    step("model fallback, models, cusp/auto and opt-out", { fallback: fell.cusp.fallback_reason, answeredBy: fell.cusp.model, auto: auto.cusp?.model });

    // Key rules on a paid request: gpt-oss has no live node, so the key's backup answers; the headers and the account
    // route say what is left of its caps.
    const s2 = await signIn();
    const roomy = (await (await authed(s2, `/v1/keys/${ruled.prefix}`, { method: "PATCH", body: JSON.stringify({ total_cap_micro: "500000", daily_cap_micro: "200000", allowed_models: ["openai/gpt-oss-20b"], backup_model: "qwen/qwen3-8b" }) })).json()) as { total_cap_micro: string; allowed_models: string[]; spent_total_micro: string };
    assert.deepEqual([roomy.total_cap_micro, roomy.allowed_models, roomy.spent_total_micro], ["500000", ["openai/gpt-oss-20b"], "0"]);
    const askRuled = (over: Record<string, unknown> = {}) => authed(ruled.key, "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "openai/gpt-oss-20b", max_tokens: 16, provider: { only: ["cusp-house"] }, messages: [{ role: "user", content: "hi" }], ...over }) });
    const paid = await askRuled();
    const paidBody = (await paid.json()) as Fell;
    assert.deepEqual([paid.status, paidBody.cusp?.model], [200, "qwen/qwen3-8b"], JSON.stringify(paidBody));
    const cost = BigInt(paidBody.cusp.costMicro);
    assert.ok(cost > 0n);
    assert.equal(paid.headers.get("cusp-key-total-left-micro"), String(500_000n - cost));
    assert.equal(paid.headers.get("cusp-key-daily-left-micro"), String(200_000n - cost));
    const flowing = await askRuled({ stream: true });
    const reserved = BigInt(flowing.headers.get("cusp-key-total-left-micro")!);
    assert.ok(reserved < 500_000n - cost, "a stream's headers count the most it can cost");
    assert.match(await flowing.text(), /\[DONE\]/);
    const ruledKey = async () => ((await (await authed(ruled.key, "/v1/account")).json()) as { key: { prefix: string; spent_total_micro: string; total_left_micro: string; backup_model: string } }).key;
    let mine = await ruledKey();
    for (let i = 0; i < 20 && BigInt(mine.total_left_micro) + BigInt(mine.spent_total_micro) !== 500_000n; i++) (await new Promise((r) => setTimeout(r, 100)), (mine = await ruledKey()));
    assert.deepEqual([mine.prefix, mine.backup_model, BigInt(mine.total_left_micro) + BigInt(mine.spent_total_micro)], [ruled.prefix, "qwen/qwen3-8b", 500_000n]);
    assert.ok(BigInt(mine.spent_total_micro) > cost && BigInt(mine.total_left_micro) > reserved);
    assert.equal((await askRuled({ fallbacks: false })).status, 503, "a request can opt out of the backup");
    step("key rules: refusals, backup model, caps in headers and account", { cost: String(cost), left: mine.total_left_micro });

    // Router: two equal nodes for one model. Requests sharing a long prompt prefix, or a session key, follow the node
    // that served the first one (prefix-cache affinity and stickiness, docs/spec.md section 10).
    const gemma = [{ id: "google/gemma-4-26b-a4b-it", engineModel: "stub", manifestRoot: GEMMA, quantization: "bf16" }];
    const na = startSimNode({ gateway: wsBase, key: seedFromSecretKey(affA.secretKey), provider: affinity.publicKey.toBase58(), engine: "stub", models: gemma, capacity: 4 });
    const nb = startSimNode({ gateway: wsBase, key: seedFromSecretKey(affB.secretKey), provider: affinity.publicKey.toBase58(), engine: "stub", models: gemma, capacity: 4 });
    nodes.push(na, nb);
    await Promise.all([na.welcomed, nb.welcomed]);
    await new Promise((r) => setTimeout(r, 3_100)); // the directory cache
    type Served = { cusp: { receipt: SignedReceiptV1 } };
    const askGemma = async (body: Record<string, unknown>) => {
      const r = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${keyRes.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "google/gemma-4-26b-a4b-it", max_tokens: 8, ...body }) });
      assert.equal(r.status, 200, await r.clone().text());
      return ((await r.json()) as Served).cusp.receipt.receipt;
    };
    const policy = "You are the triage agent for a support desk. Classify the ticket, then reply in one line. ".repeat(30);
    const leader = await askGemma({ messages: [{ role: "system", content: policy }, { role: "user", content: "ticket 0" }] });
    const followers = await Promise.all([1, 2, 3].map((i) => askGemma({ messages: [{ role: "system", content: policy }, { role: "user", content: `ticket ${i}` }] })));
    assert.deepEqual(followers.map((r) => r.signer), [leader.signer, leader.signer, leader.signer], "fan-out follows the leader's node");
    await new Promise((r) => setTimeout(r, 300));
    const fgen = (await (await fetch(`${BASE}/v1/generation?id=${followers[0]!.requestId}`)).json()) as { timing: { prefix_blocks: number | null } };
    assert.ok((fgen.timing.prefix_blocks ?? 0) >= 4, JSON.stringify(fgen.timing));
    const s0 = await askGemma({ messages: [{ role: "user", content: "turn 1" }], prompt_cache_key: "conversation-42" });
    const sessionTurns = [];
    for (const t of [2, 3, 4]) sessionTurns.push(await askGemma({ messages: [{ role: "user", content: `turn ${t}` }], prompt_cache_key: "conversation-42" }));
    assert.deepEqual(sessionTurns.map((r) => r.signer), [s0.signer, s0.signer, s0.signer], "a session stays on its node");
    step("prefix and session affinity", { leader: leader.signer.slice(0, 6), followers: followers.map((r) => r.signer.slice(0, 6)), prefixBlocks: fgen.timing.prefix_blocks, session: s0.signer.slice(0, 6) });

    // Community models: a file outside the catalogue, published by the provider that serves it.
    const published = { id: "ada/tiny-gguf", engineModel: "stub", manifestRoot: FILE, quantization: "Q4_K_M", community: { name: "Tiny GGUF", base: null, architecture: "llama", format: "gguf" as const, file: "tiny.gguf", sizeBytes: 1000, measured: { tps: 4.2, ttftMs: 900, memMiB: 12, at: Date.now() } } };
    const cm = startSimNode({ gateway: wsBase, key: seedFromSecretKey(adaNode.secretKey), provider: ada.publicKey.toBase58(), engine: "stub", capacity: 1, models: [published] });
    nodes.push(cm);
    assert.equal((await cm.welcomed).status, "probation");
    await new Promise((r) => setTimeout(r, 3_500)); // past the directory's cache
    const squatter = startSimNode({ gateway: wsBase, key: seedFromSecretKey(bobNode.secretKey), provider: bob.publicKey.toBase58(), engine: "stub", models: [published] });
    nodes.push(squatter);
    await squatter.welcomed;
    await new Promise((r) => setTimeout(r, 500));
    type Listed = { id: string; cusp: { community?: boolean; endpoints: number; fingerprint?: string; creator?: { provider: string }; speed?: { tps_p50: number; label: string; source: string }; pricing: { prompt: string | null } } };
    const entries = ((await (await fetch(`${BASE}/v1/models`)).json()) as { data: Listed[] }).data.filter((m) => m.cusp.community);
    assert.equal(entries.length, 1, JSON.stringify(entries));
    const entry = entries[0]!;
    assert.deepEqual([entry.id, entry.cusp.endpoints, entry.cusp.fingerprint, entry.cusp.creator?.provider, entry.cusp.speed?.label, entry.cusp.speed?.source], ["ada/tiny-gguf", 1, FILE, ada.publicKey.toBase58(), "Slow", "measured"]);
    const eps2 = (await (await fetch(`${BASE}/v1/models/ada/tiny-gguf/endpoints`)).json()) as { data: { provider: string; routable: boolean; reason: string | null }[] };
    assert.match(eps2.data.find((e) => e.provider === bob.publicKey.toBase58())?.reason ?? "", /belongs to another provider/, "nobody else can serve under ada's name");
    const named = (await (await chat({ model: "ada/tiny-gguf", provider: {} })).json()) as { model: string; cusp: { costMicro: string; receipt: { receipt: { manifestRoot: string; provider: string } } } };
    assert.deepEqual([named.model, named.cusp.receipt.receipt.manifestRoot, named.cusp.receipt.receipt.provider], ["ada/tiny-gguf", FILE, ada.publicKey.toBase58()]);
    assert.ok(BigInt(named.cusp.costMicro) > 0n);
    cm.setBroken(true);
    assert.equal((await chat({ model: "ada/tiny-gguf", provider: {} })).status, 502, "a failure is not answered by another model");
    cm.close();
    await new Promise((r) => setTimeout(r, 3_500));
    assert.equal((await chat({ model: "ada/tiny-gguf", provider: {} })).status, 503, "nothing stands in for a community model");
    assert.equal(((await (await fetch(`${BASE}/v1/community/ada/other/available?provider=${bob.publicKey.toBase58()}`)).json()) as { available: boolean }).available, false);
    step("community model: published, listed, paid by name, never substituted", { listed: entry.cusp, costMicro: named.cusp.costMicro });

    // Failover: the session's node breaks before its first token, the other one answers, and that answer is billed.
    const [broken, spare] = s0.signer === affA.publicKey.toBase58() ? [na, nb] : [nb, na];
    broken.setBroken(true);
    const spareBefore = spare.served();
    const moved2 = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${keyRes.key}` }, body: JSON.stringify({ model: "google/gemma-4-26b-a4b-it", max_tokens: 8, messages: [{ role: "user", content: "turn 5" }], prompt_cache_key: "conversation-42" }) });
    const answered = (await moved2.json()) as { cusp: { costMicro: string } };
    assert.equal(spare.served(), spareBefore + 1);
    assert.ok(BigInt(answered.cusp.costMicro) > 0n, "the second node's answer is paid for");
    spare.setBroken(true);
    const down = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${keyRes.key}` }, body: JSON.stringify({ model: "google/gemma-4-26b-a4b-it", max_tokens: 8, messages: [{ role: "user", content: "turn 6" }], fallbacks: false }) });
    assert.equal(down.status, 502);
    // The same failure with fallback on: every gemma node errors at run time, so another model answers.
    const rescued = (await (await chat({ model: "google/gemma-4-26b-a4b-it", provider: { only: ["cusp-affinity", "cusp-house"] } })).json()) as Fell;
    assert.deepEqual([rescued.cusp?.model, rescued.cusp?.fallback_reason], ["qwen/qwen3-8b", "no google/gemma-4-26b-a4b-it provider answered (engine_error)"], JSON.stringify(rescued));
    // A node that accepts the request and never answers is given up on, told to stop, and the next one answers.
    broken.setBroken(false);
    spare.setBroken(false);
    broken.setHung(true);
    const t0 = Date.now();
    const unhung = (await (await chat({ model: "google/gemma-4-26b-a4b-it", provider: { only: ["cusp-affinity"] }, prompt_cache_key: "conversation-42" })).json()) as Fell;
    const spareSigner = (spare === na ? affA : affB).publicKey.toBase58();
    assert.equal(unhung.cusp?.receipt.receipt.signer, spareSigner, JSON.stringify(unhung));
    step("a broken model falls back, a hung node is given up on", { reason: rescued.cusp.fallback_reason, waitedMs: Date.now() - t0 });
    const idle = (await (await fetch(`${BASE}/v1/account`, { headers: { authorization: `Bearer ${keyRes.key}` } })).json()) as { balance: { heldMicro: string } };
    assert.equal(idle.balance.heldMicro, "0", "nothing stays held when every node failed");
    step("failover is billed once, and a failed request holds nothing", { costMicro: answered.cusp.costMicro });

    results.ok = true;
  } catch (e) {
    results.ok = false;
    results.error = String((e as Error).stack ?? e);
    results.devLogTail = devLog.slice(-4000);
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
    console.log("e2e: all checks passed");
    process.exit(0);
  },
  (e) => {
    console.error("e2e FAILED:", e);
    process.exit(1);
  },
);
