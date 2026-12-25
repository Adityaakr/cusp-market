/**
 * Agents on chain (docs/agent-wallets.md): the owner's registry transactions, the check of the policy hash a registered
 * agent runs under, and every refusal. The chain is an in-memory RPC holding real account layouts; the registry
 * programs themselves are exercised by test/live/agent-onchain.devnet.ts.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { AGENT_KEYS, agentAccount, agentMetadataAccount, MAINNET_GENESIS_HASH, policyHash, registryRootConfig } from "@cusp/sdk/agent-onchain";
import { Hono } from "hono";
import { Keypair, Transaction } from "@solana/web3.js";

import { ApiError, errorResponse } from "../src/errors";
import type { Env } from "../src/env";
import { assertNotMainnet, checkRegistration, hashOfPolicy, READING_MS, READING_STALE_MS, RegistrationReader } from "../src/keys/onchain";
import { readOutcomes, registerOnchainRoutes } from "../src/keys/onchain-routes";
import { EMPTY_ROW, policyOf, type KeyPolicy, type PolicyRow } from "../src/keys/policy";
import { ChannelSessionCore } from "../src/payments/channel-session";
import { JsonRpc } from "../src/payments/solana";
import { MemoryStorage } from "../src/payments/storage";
import { d1 } from "./support/d1";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const ROOT_CONFIG = "KtgIUhPR3/ZNOlGXG9QvQs2sjWMiCse1PcKAj6OJ1RFAG5b6EAq9YROqOPm3p8r3LqLHdO+o3JzoPantQIb7ZzOBl+8Ftb45/A==";
const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const str = (s: string) => cat(Uint8Array.of(enc(s).length, 0, 0, 0), enc(s));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

const owner = Keypair.generate();
const agent = Keypair.generate();
const OWNER = owner.publicKey.toBase58();
const AGENT = agent.publicKey.toBase58();

/** Accounts by address, as base64; what the RPC below answers from. */
let chain: Map<string, string>;
let genesis: string;
let down: boolean;
let calls: string[];

const meta = (key: string, value: string) => chain.set(agentMetadataAccount(AGENT, key), b64(cat(Uint8Array.of(48, 145, 12, 249, 176, 141, 197, 187), agent.publicKey.toBytes(), Uint8Array.of(0, 255), str(key), str(value))));
/** What the registry holds once the owner's transaction lands. */
function land(policyHash: string, by = owner) {
  chain.set(agentAccount(AGENT), b64(cat(Uint8Array.of(241, 119, 69, 140, 233, 9, 112, 50), new Uint8Array(32), by.publicKey.toBytes(), by.publicKey.toBytes(), agent.publicKey.toBytes(), Uint8Array.of(255, 1, 0), new Uint8Array(120), Uint8Array.of(0, 0, 0), str("https://x.test"), str("Agent"), str(""))));
  meta(AGENT_KEYS.role, "buyer");
  meta(AGENT_KEYS.agentKey, AGENT);
  meta(AGENT_KEYS.policyHash, policyHash);
}

const answer = (method: string, params: unknown[]): unknown => {
  const acct = (a: string) => (chain.has(a) ? { owner: "x", lamports: 1, data: [chain.get(a), "base64"], executable: false } : null);
  if (method === "getGenesisHash") return genesis;
  if (method === "getLatestBlockhash") return { value: { blockhash: DEVNET_GENESIS, lastValidBlockHeight: 1 } };
  if (method === "getAccountInfo") return { value: acct(params[0] as string) };
  if (method === "getMultipleAccounts") return { value: (params[0] as string[]).map(acct) };
  if (method === "getSignaturesForAddress") return [];
  throw new Error(method);
};
const realFetch = globalThis.fetch;
let url = 0;
beforeEach(() => {
  chain = new Map([[registryRootConfig(), ROOT_CONFIG]]);
  genesis = DEVNET_GENESIS;
  down = false;
  calls = [];
  url++;
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown[] };
    calls.push(method);
    if (down) throw new TypeError("network down");
    return Response.json({ result: answer(method, params) });
  }) as typeof fetch;
});
afterEach(() => void (globalThis.fetch = realFetch));

const code = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ApiError ? `${e.status} ${e.code}` : String(e)));
const rules = (o: Partial<KeyPolicy> = {}): KeyPolicy => ({ ...policyOf(EMPTY_ROW), dailyCapMicro: "500000", allowedModels: ["qwen/qwen3-8b"], ...o });
const rpc = () => new JsonRpc(`http://rpc.test/${url}`, { retries: 0 });

/* ---------- the routes, on a real schema ---------- */

function gateway(env: Partial<Env> = {}) {
  const db = d1();
  const app = new Hono<{ Bindings: Env }>();
  app.onError((e) => (e instanceof ApiError ? errorResponse(e) : errorResponse(new ApiError(500, "server_error", "internal", String(e)))));
  const reader = new RegistrationReader();
  registerOnchainRoutes(app, {
    session: async (c) => c.req.header("x-test-account") ?? OWNER,
    changed: () => undefined,
    view: async (e, account, prefix) => e.DB.prepare("SELECT agent_key, chain_policy_hash, chain_revoked, register_tx FROM api_keys WHERE account = ? AND prefix = ?").bind(account, prefix).first(),
    spend: async () => ({ todayMicro: "0", totalMicro: "0" }),
    reader,
  });
  const bindings = { DB: db, CLUSTER: "devnet", PUBLIC_API_URL: "https://api.test", SOLANA_RPC_URL: `http://rpc.test/${url}`, ...env } as unknown as Env;
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(path, { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, bindings);
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  const key = (prefix: string, account = OWNER) => db.prepare("INSERT INTO api_keys (hash, account, name, prefix, created_at, daily_cap_micro, allowed_models) VALUES (?, ?, 'research', ?, 1, '500000', '[\"qwen/qwen3-8b\"]')").bind(`h-${prefix}`, account, prefix).run();
  return { db, call, key };
}

test("registering: one transaction for the owner's wallet and the agent's key, with the hash of the current rules", async () => {
  const g = gateway();
  await g.key("k1");
  const { status, json } = await g.call("/v1/keys/k1/onchain/register", { agent_key: AGENT });
  assert.equal(status, 200, JSON.stringify(json));
  assert.equal(json.policy_hash, hashOfPolicy(rules()));
  const tx = Transaction.from(Buffer.from(json.transaction, "base64"));
  assert.equal(tx.feePayer?.toBase58(), OWNER);
  assert.deepEqual(json.signers, [OWNER, AGENT]);
  assert.equal(tx.instructions.length, 5);
  const written = Buffer.concat(tx.instructions.map((i) => i.data)).toString("latin1");
  for (const want of ["cusp.role", "buyer", "cusp.agent_key", AGENT, "cusp.policy_hash", json.policy_hash, "cusp.links", `https://api.test/v1/agents/${AGENT}/card.json`]) assert.ok(written.includes(want), want);
  tx.partialSign(owner, agent);
  assert.ok(tx.verifySignatures());
  assert.ok(tx.serialize().length <= 1232);
  // Building it records nothing: the agent is not registered until the chain says so.
  assert.equal((await g.db.prepare("SELECT agent_key FROM api_keys").first<{ agent_key: string | null }>())?.agent_key, null);
});

test("confirming records only what the chain says, and only for its owner", async () => {
  const g = gateway();
  await g.key("k1");
  await g.key("k2");
  assert.equal((await g.call("/v1/keys/k1/onchain/confirm", { agent_key: AGENT })).json.error.code, "agent_not_registered");
  land(hashOfPolicy(rules()), Keypair.generate());
  assert.equal((await g.call("/v1/keys/k1/onchain/confirm", { agent_key: AGENT })).json.error.code, "agent_owner_mismatch");
  land(hashOfPolicy(rules()));
  assert.equal((await g.call("/v1/keys/k1/onchain/confirm", { agent_key: AGENT, signature: "5sig" })).status, 200);
  assert.deepEqual({ ...(await g.db.prepare("SELECT agent_key, chain_policy_hash, chain_revoked, register_tx FROM api_keys WHERE prefix = 'k1'").first()) }, { agent_key: AGENT, chain_policy_hash: hashOfPolicy(rules()), chain_revoked: 0, register_tx: "5sig" });
  // One key, one agent.
  assert.equal((await g.call("/v1/keys/k2/onchain/confirm", { agent_key: AGENT })).json.error.code, "agent_key_taken");
  assert.equal((await g.call("/v1/keys/k2/onchain/register", { agent_key: AGENT })).json.error.code, "agent_key_taken");
  // Another account sees no such key.
  assert.equal((await g.call("/v1/keys/k1/onchain/policy", {}, { "x-test-account": AGENT })).status, 404);
});

test("changed rules and a revocation are the owner's to sign, alone", async () => {
  const g = gateway();
  await g.key("k1");
  assert.equal((await g.call("/v1/keys/k1/onchain/policy", {})).json.error.code, "agent_not_registered");
  land(hashOfPolicy(rules()));
  await g.call("/v1/keys/k1/onchain/confirm", { agent_key: AGENT });
  await g.db.prepare("UPDATE api_keys SET daily_cap_micro = '1000' WHERE prefix = 'k1'").run();
  const next = hashOfPolicy(rules({ dailyCapMicro: "1000" }));
  const update = (await g.call("/v1/keys/k1/onchain/policy", {})).json;
  assert.deepEqual([update.policy_hash, update.signers], [next, [OWNER]]);
  assert.ok(Transaction.from(Buffer.from(update.transaction, "base64")).instructions[0]!.data.toString("latin1").includes(next));
  // Revoked here first; the registry can still be told.
  await g.db.prepare("UPDATE api_keys SET revoked_at = 5 WHERE prefix = 'k1'").run();
  const revoke = (await g.call("/v1/keys/k1/onchain/revoke", {})).json;
  assert.deepEqual(revoke.signers, [OWNER]);
  meta(AGENT_KEYS.status, "revoked");
  assert.equal((await g.call("/v1/keys/k1/onchain/confirm", {})).json.chain_revoked, 1);
  assert.equal((await g.call(`/v1/agents/${AGENT}`)).json.revoked, true);
});

test("the public record carries the rules its hash can be checked against, and nothing for an agent that is not registered", async () => {
  const g = gateway();
  await g.key("k1");
  assert.equal((await g.call(`/v1/agents/${AGENT}`)).status, 404);
  land(hashOfPolicy(rules()));
  await g.call("/v1/keys/k1/onchain/confirm", { agent_key: AGENT });
  await g.db.prepare("INSERT INTO requests (id, account, key_hash, model, status, billed_micro, receipt_hash, created_at) VALUES ('r1', 'chan', 'h-k1', 'qwen/qwen3-8b', 'ok', '120', 'aa', 5), ('r2', ?, 'h-k1', 'qwen/qwen3-8b', 'error', '0', NULL, 6)").bind(OWNER).run();
  const { json } = await g.call(`/v1/agents/${AGENT}`);
  assert.equal(json.registry.state, "active");
  assert.equal(json.registry.onchain_policy_hash, json.registry.policy_hash);
  assert.deepEqual([json.rules.daily_cap_micro, "paused" in json.rules], ["500000", false]);
  assert.deepEqual([json.spend.receipts, json.spend.receipts_micro, json.receipts.length], [1, "120", 1]);
  assert.ok(!JSON.stringify(json).includes("h-k1"), "the key's hash stays private");
  assert.equal((await g.call(`/v1/agents/${AGENT}/card.json`)).json.registrations[0].agentId, AGENT);
});

test("the hash can be recomputed from the public rules, whichever rules are set", async () => {
  const g = gateway();
  await g.key("k1");
  await g.db.prepare("UPDATE api_keys SET max_price = '{\"prompt\":0.1,\"completion\":null}', backup_model = 'qwen/qwen3-4b', request_cap_micro = '10', approval_above_micro = '5', rate_limit_per_min = 6, expires_at = 4000000000000, min_tier = 'metered', allowed_providers = '[\"b\",\"a\"]', total_cap_micro = '9' WHERE prefix = 'k1'").run();
  const row = (await g.db.prepare("SELECT * FROM api_keys").first<PolicyRow>())!;
  land(hashOfPolicy(policyOf(row)));
  await g.call("/v1/keys/k1/onchain/confirm", { agent_key: AGENT });
  const { json } = await g.call(`/v1/agents/${AGENT}`);
  assert.equal(Object.values(json.rules).filter((v) => v === null).length, 0);
  assert.equal(policyHash(json.rules), json.registry.onchain_policy_hash);
});

test("mainnet is refused before anything is built or read", async () => {
  for (const env of [{ SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" }, { CLUSTER: "mainnet-beta" }]) {
    const g = gateway(env as Partial<Env>);
    await g.key("k1");
    assert.equal((await g.call("/v1/keys/k1/onchain/register", { agent_key: AGENT })).json.error.code, "mainnet_refused");
    assert.deepEqual(calls, []);
  }
  genesis = MAINNET_GENESIS_HASH;
  const g = gateway();
  await g.key("k1");
  assert.equal((await g.call("/v1/keys/k1/onchain/register", { agent_key: AGENT })).json.error.code, "mainnet_refused");
  assert.deepEqual(calls, ["getGenesisHash"]);
  // A refusal is not remembered as a pass.
  assert.equal(await code(assertNotMainnet(rpc(), rpc().url)), "403 mainnet_refused");
});

/* ---------- the check on every request ---------- */

const held = (policy: KeyPolicy, o: { fresh?: KeyPolicy; reader?: RegistrationReader; now?: number } = {}) => {
  const key = { account: OWNER, agentKey: AGENT, policy };
  return checkRegistration(key, { reader: o.reader ?? new RegistrationReader(), rpc: async () => rpc(), fresh: async () => ({ ...key, policy: o.fresh ?? policy }), ...(o.now ? { now: o.now } : {}) });
};

test("an agent runs only under the rules its owner signed", async () => {
  assert.equal(await code(held(rules())), "403 agent_not_registered");
  land(hashOfPolicy(rules()));
  assert.equal(await code(held(rules())), null);
  const e = await held(rules({ dailyCapMicro: "900000" })).then(() => null, (x: ApiError) => x);
  assert.equal(e?.code, "policy_hash_mismatch");
  assert.deepEqual([e?.extra.policy_hash, e?.extra.onchain_policy_hash, e?.extra.rule], [hashOfPolicy(rules({ dailyCapMicro: "900000" })), hashOfPolicy(rules()), "policy_hash"]);
  // A pause is a switch, not a rule.
  assert.equal(await code(held(rules({ pausedAt: 5 }))), null);
  meta(AGENT_KEYS.status, "revoked");
  assert.equal(await code(held(rules())), "401 agent_revoked");
  land(hashOfPolicy(rules()), Keypair.generate());
  assert.equal(await code(held(rules())), "403 agent_owner_mismatch");
  // An agent that is not registered costs no read.
  calls.length = 0;
  await checkRegistration({ account: OWNER, agentKey: null, policy: rules() }, { reader: new RegistrationReader(), rpc: async () => rpc(), fresh: async () => null });
  assert.deepEqual(calls, []);
});

test("a refusal is never made from old readings: the owner's new rules count as soon as they are signed", async () => {
  const reader = new RegistrationReader();
  const [old, next] = [rules(), rules({ dailyCapMicro: "1" })];
  land(hashOfPolicy(old));
  const t = Date.now();
  await held(old, { reader, now: t });
  await held(old, { reader, now: t + READING_MS });
  assert.equal(calls.filter((m) => m === "getMultipleAccounts").length, 1, "one read serves a minute of requests");
  // Signed a moment ago, while this isolate still holds both the old reading and the old rules.
  land(hashOfPolicy(next));
  const k = await checkRegistration({ account: OWNER, agentKey: AGENT, policy: next }, { reader, rpc: async () => rpc(), fresh: async () => null, now: t + 10 });
  assert.equal(k.policy.dailyCapMicro, "1");
  assert.equal((await held(old, { reader, fresh: next, now: t + 20 })).policy.dailyCapMicro, "1", "the request runs under the new rules, not the cached ones");
});

test("while Solana does not answer, the last reading serves for ten minutes, then nothing is spent", async () => {
  const reader = new RegistrationReader();
  land(hashOfPolicy(rules()));
  const t = Date.now();
  await held(rules(), { reader, now: t });
  down = true;
  assert.equal(await code(held(rules(), { reader, now: t + READING_STALE_MS - 1 })), null);
  assert.equal(await code(held(rules(), { reader, now: t + READING_STALE_MS })), "503 chain_unavailable");
  assert.equal(await code(held(rules())), "503 chain_unavailable");
});

test("no feedback yet reads as none", async () => {
  const o = await readOutcomes(rpc(), AGENT);
  assert.deepEqual([o.count, o.outcomes, o.partial], [0, [], false]);
});

/* ---------- one budget over two ledgers ---------- */

test("what an agent spent elsewhere counts against its caps on this ledger", async () => {
  const core = new ChannelSessionCore(new MemoryStorage(), {});
  await core.ensure("a");
  await core.grantCredits("1000000");
  const away = { todayMicro: "300", totalMicro: "700", heldMicro: "50" };
  const hold = (id: string, amount: string, caps: object) => core.hold(id, amount, null, { caps: { key: "k", keyElsewhere: away, ...caps } });
  const daily = await hold("1", "151", { keyDailyMicro: "500" });
  assert.deepEqual([daily.ok, !daily.ok && daily.code, !daily.ok && daily.availableMicro], [false, "key_cap", "150"]);
  const total = await hold("2", "251", { keyTotalMicro: "1000" });
  assert.deepEqual([total.ok, !total.ok && total.code], [false, "key_total_cap"]);
  const ok = await hold("3", "150", { keyDailyMicro: "500", keyTotalMicro: "1000" });
  assert.deepEqual(ok.ok && ok.key, { todayMicro: "300", totalMicro: "700", heldMicro: "200" });
});

test("a registration past half its life is read again behind the request, once however many requests there are", async () => {
  land(hashOfPolicy(rules()));
  const reader = new RegistrationReader();
  const t = Date.now();
  let reads = 0;
  const slow = async () => (reads++, rpc());
  const later: Promise<unknown>[] = [];
  const at = (now: number) => checkRegistration({ account: OWNER, agentKey: AGENT, policy: rules() }, { reader, rpc: slow, fresh: async () => null, now, later: (p) => later.push(p) });
  await at(t);
  await at(t + 1_000);
  assert.deepEqual([reads, later.length], [1, 0]);
  await Promise.all([at(t + READING_MS / 2 + 1), at(t + READING_MS / 2 + 1)]);
  await Promise.all(later);
  assert.deepEqual([reads, later.length], [2, 1]);
  await at(t + READING_MS + 1);
  assert.equal(reads, 2, "the refreshed reading serves past the first one's end");
});
