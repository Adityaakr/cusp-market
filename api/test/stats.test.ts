import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";

import { CUSP_V2_PROGRAM } from "../src/anchor/receipts";
import { buildStats, latencyOf, requestDays, thin } from "../src/stats/build";
import { discriminator, INSTRUCTIONS, OPERATOR_KINDS, readTx, syncChain, type ChainRpc, type RawTx } from "../src/stats/chain";
import { recordSignin, walletTypeSchema } from "../src/stats/wallets";
import { setInternal } from "../src/traffic";
import { d1 } from "./support/d1";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-29T12:00:00Z");
const key = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const [ANA, BO, NODE, CHECK, OPERATOR, IDLE] = [key(1), key(2), key(3), key(4), key(5), key(6)];
const env = (DB: D1Database) => ({ DB, FEE_BPS: "200", DEV_SHARE_BPS: "100" });

let id = 0;
interface Req { account: string; at: number; ok?: boolean; traffic?: string | null; ttft?: number; billed?: number; earned?: number }
const request = (db: D1Database, r: Req) =>
  db
    .prepare(
      `INSERT INTO requests (id, account, key_hash, provider, signer, model, status, billed_micro, provider_micro, prompt_tokens, completion_tokens, cached_tokens, ttft_ms, latency_ms, gw_ttft_ms, receipt_hash, tier, created_at, traffic)
       VALUES (?, ?, 'k', ?, 's', 'qwen/qwen3-8b', ?, ?, ?, 10, 20, 0, ?, 900, 700, 'h', 'signed', ?, ?)`,
    )
    .bind(`r${id++}`, r.account, NODE, r.ok === false ? "error" : "ok", String(r.billed ?? 103), String(r.earned ?? 100), r.ttft ?? 500, r.at, r.traffic ?? null)
    .run();
const account = (db: D1Database, a: string, at: number, ip: string) => db.prepare("INSERT INTO accounts (id, kind, created_at, ip_hash) VALUES (?, 'wallet', ?, ?)").bind(a, at, ip).run();

const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const bytes = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const disc = (name: string) => Uint8Array.from(discriminator(name).match(/../g)!.map((h) => parseInt(h, 16)));
const str = (s: string) => bytes(new Uint8Array(new Uint32Array([s.length]).buffer), new TextEncoder().encode(s));
const tx = (signer: string, ...data: Uint8Array[]): RawTx => ({ meta: null, transaction: { message: { accountKeys: [key(9), signer, CUSP_V2_PROGRAM], instructions: data.map((d) => ({ programIdIndex: 2, accounts: [1], data: encodeBase58(d) })) } } });

test("the instruction list is the program's own", () => {
  const idl = JSON.parse(readFileSync(join(import.meta.dirname, "../../sdk/src/program/idl/cusp.json"), "utf8")) as { instructions: { name: string; discriminator: number[] }[] };
  assert.deepEqual([...INSTRUCTIONS].sort(), idl.instructions.map((i) => i.name).sort());
  for (const i of idl.instructions) assert.equal(discriminator(i.name), i.discriminator.map((b) => b.toString(16).padStart(2, "0")).join(""));
  for (const k of OPERATOR_KINDS) assert.ok(k === "program" || (INSTRUCTIONS as readonly string[]).includes(k), k);
});

test("a transaction is named by its program instruction, with its signer and the USDC it moved", () => {
  const register = bytes(disc("register_provider"), str("node one"), str("https://x.y"), new Uint8Array(32), u64(10_000_000n), new Uint8Array(8));
  assert.deepEqual(readTx(tx(ANA, register), CUSP_V2_PROGRAM), { kind: "register_provider", signer: ANA, amount: "10000000" });
  assert.deepEqual(readTx(tx(ANA, bytes(disc("fund_dev_vaults"), u64(7n), u64(166n))), CUSP_V2_PROGRAM), { kind: "fund_dev_vaults", signer: ANA, amount: "166" });
  assert.deepEqual(readTx(tx(ANA, bytes(disc("set_paused"), Uint8Array.of(1))), CUSP_V2_PROGRAM), { kind: "set_paused", signer: ANA, amount: null });
  assert.equal(readTx(tx(ANA, Uint8Array.of(1, 2, 3)), CUSP_V2_PROGRAM).kind, "program");
});

/** The program's history as an RPC serves it: newest first, `before` and `until` exclusive, pages of `limit`. */
function rpcOf(history: { signature: string; at: number; err?: unknown; tx: RawTx | null }[]): ChainRpc & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    call: async <T>(method: string, params: unknown[]): Promise<T> => {
      calls.push(method);
      if (method === "getTransaction") return (history.find((h) => h.signature === params[0])?.tx ?? null) as T;
      const o = params[1] as { limit: number; before?: string; until?: string };
      let rows = [...history].reverse();
      if (o.before) rows = rows.slice(rows.findIndex((r) => r.signature === o.before) + 1);
      if (o.until) rows = rows.slice(0, rows.findIndex((r) => r.signature === o.until));
      return rows.slice(0, o.limit).map((r, i) => ({ signature: r.signature, slot: 1000 - i, blockTime: r.at / 1000, err: r.err ?? null })) as T;
    },
  };
}

test("the chain is read once: every page, oldest first, and a second pass adds only what is new", async () => {
  const db = d1();
  const history = Array.from({ length: 1_205 }, (_, i) => ({ signature: `sig${i}`, at: NOW - (1_300 - i) * 1000, tx: tx(ANA, bytes(disc("add_stake"), u64(BigInt(i)))) as RawTx | null }));
  history[3]!.tx = null; // the RPC never has this one
  const rpc = rpcOf(history);
  assert.deepEqual(await syncChain(db, rpc, CUSP_V2_PROGRAM, NOW, 20), { added: 1_205, read: 19, left: 1_186 });
  assert.equal((await db.prepare("SELECT signature FROM chain_txs ORDER BY rowid LIMIT 1").first<{ signature: string }>())!.signature, "sig0");
  history.push({ signature: "new", at: NOW, tx: tx(BO, bytes(disc("add_stake"), u64(5n))) });
  assert.equal((await syncChain(db, rpc, CUSP_V2_PROGRAM, NOW, 2_000)).added, 1);
  for (let i = 0; i < 4; i++) await syncChain(db, rpc, CUSP_V2_PROGRAM, NOW, 2_000);
  const left = await db.prepare("SELECT kind, COUNT(*) AS n FROM chain_txs GROUP BY kind ORDER BY n").all<{ kind: string; n: number }>();
  assert.deepEqual(left.results.map((r) => ({ ...r })), [{ kind: "unknown", n: 1 }, { kind: "add_stake", n: 1_205 }]);
});

test("users and CUSP are never mixed, and every total is their sum", async () => {
  const db = d1();
  await account(db, ANA, NOW - 3 * DAY, "home");
  await account(db, CHECK, NOW - 4 * DAY, "office");
  await account(db, IDLE, NOW - 4 * DAY, "office"); // never sent a request, same network as a flagged wallet
  await setInternal(db, [CHECK], true, "canary", NOW);
  await request(db, { account: CHECK, at: NOW - 4 * DAY, traffic: "internal", ttft: 9_000 });
  for (const ttft of [400, 600]) await request(db, { account: ANA, at: NOW - 3 * DAY, ttft });
  await request(db, { account: ANA, at: NOW, ok: false, billed: 0, earned: 0 });
  await request(db, { account: `x402:${BO}`, at: NOW, ttft: 500 });
  await request(db, { account: CHECK, at: NOW, traffic: "warm" });
  await db.prepare("INSERT INTO ops_wallets (account, note) VALUES (?, 'node')").bind(NODE).run();
  await db.prepare("INSERT INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES (?, 'our devnet node', 'active', '5', '[]', '{}', 1)").bind(NODE).run();
  await db.prepare("INSERT INTO chain_txs (signature, slot, at, ok, kind, signer, amount_micro) VALUES ('a', 1, ?1, 1, 'init_config', ?2, NULL), ('b', 2, ?1, 1, 'register_provider', ?3, '5'), ('c', 3, ?1, 1, 'add_stake', ?4, '7'), ('d', 4, ?1, 0, 'add_stake', ?4, '9'), ('e', 5, ?1, 1, NULL, NULL, NULL)").bind(NOW, OPERATOR, NODE, ANA).run();
  await db.prepare("INSERT INTO deposits (signature, account, mint, amount_micro, slot, block_time, created_at, credited_at) VALUES ('dep', ?, 'm', '1000000', 6, ?, 1, 1)").bind(ANA, NOW / 1000).run();
  await recordSignin(db, ANA, "phantom", NOW);
  await recordSignin(db, CHECK, "solflare", NOW);

  const s = await buildStats(env(db), NOW);
  const all = s.ranges.all;
  assert.deepEqual(all.gateway.requests, { users: 4, cusp: 1, total: 5 });
  assert.deepEqual(all.gateway.succeeded, { users: 3, cusp: 1, total: 4 });
  assert.equal(all.gateway.success_rate, 0.75);
  assert.equal(all.gateway.keep_warm, 1);
  assert.deepEqual(all.gateway.tokens.total, { users: 90, cusp: 30, total: 120 });
  assert.deepEqual(all.gateway.billed, { users: "309", cusp: "103", total: "412" });
  // The parts of what was billed add up to it.
  for (const side of ["users", "cusp", "total"] as const) assert.equal(BigInt(all.gateway.provider_earnings[side]) + BigInt(all.gateway.cusp_fee[side]) + BigInt(all.gateway.model_developers[side]), BigInt(all.gateway.billed[side]));
  assert.deepEqual(all.gateway.latency.first_token, { p50_ms: 500, p95_ms: null, n: 3 });
  assert.deepEqual(all.gateway.paid_with.x402, { users: 1, cusp: 0 });
  assert.deepEqual(all.gateway.buyers, { users: 2, cusp: 1 });
  // An unread transaction and the operator's are CUSP's; a failed one is counted and moved nothing.
  assert.deepEqual(all.onchain.transactions, { users: 3, cusp: 3, total: 6, failed: 1 });
  assert.deepEqual(all.onchain.moved.total, { users: "1000007", cusp: "5", total: "1000012" });
  assert.deepEqual(all.onchain.providers_registered, { users: 0, cusp: 1 });
  assert.deepEqual(all.wallets.seen, { users: 2, cusp: 4, total: 6 }); // Ana and Bo; the check, the idle one, the operator and the node
  assert.equal(all.wallets.deposited, 1);
  assert.deepEqual(all.wallets.signed_in_with, [{ type: "phantom", wallets: 1 }]);
  assert.equal(all.providers[0]!.cusp, true);
  assert.equal(all.providers[0]!.name, "our node");
  assert.ok(!/devnet|testnet/i.test(JSON.stringify(s)));
  assert.deepEqual(s.now.providers.registered, { users: 0, cusp: 1 });
  assert.equal(s.chain.unread, 1);
  // The days add up to the range, and no wallet address of a buyer is in the answer beyond the public chain feed.
  assert.equal(s.daily.reduce((n, d) => n + d.requests.users + d.requests.cusp, 0), all.gateway.requests.total);
  assert.equal(s.daily.reduce((n, d) => n + d.transactions.users + d.transactions.cusp, 0), all.onchain.transactions.total);
  assert.equal(s.daily.reduce((n, d) => n + d.new_wallets, 0), all.wallets.seen.users);
  assert.ok(!JSON.stringify(s).includes(BO));
  assert.ok(!JSON.stringify(s).includes("home") && !JSON.stringify(s).includes("office"));
});

test("a period counts only its own days, and a returning wallet is one seen before it", async () => {
  const db = d1();
  await account(db, ANA, NOW - 20 * DAY, "home");
  await request(db, { account: ANA, at: NOW - 20 * DAY });
  await request(db, { account: ANA, at: NOW - 6 * DAY });
  await request(db, { account: `x402:${BO}`, at: NOW - 7 * DAY });
  const s = await buildStats(env(db), NOW);
  assert.equal(s.ranges["7d"].from, "2026-12-23");
  assert.equal(s.ranges["7d"].gateway.requests.total, 1);
  assert.deepEqual([s.ranges["7d"].wallets.active, s.ranges["7d"].wallets.new, s.ranges["7d"].wallets.returning], [1, 0, 1]);
  assert.equal(s.ranges["30d"].gateway.requests.total, 3);
  assert.equal(s.ranges["30d"].from, s.ranges.all.from);
});

test("a day that has ended is added up once; flagging a wallet adds it up again", async () => {
  const db = d1();
  await request(db, { account: ANA, at: NOW - 2 * DAY });
  await request(db, { account: ANA, at: NOW });
  const users = async () => [...(await requestDays(db, NOW)).values()].flatMap((d) => d.groups).filter((g) => !g.cusp).reduce((n, g) => n + g.n, 0);
  assert.equal(await users(), 2);
  assert.deepEqual((await db.prepare("SELECT day FROM stats_days ORDER BY day").all<{ day: string }>()).results.map((r) => r.day), ["2026-12-27", "2026-12-28"]);
  await request(db, { account: ANA, at: NOW });
  assert.equal(await users(), 3);
  await setInternal(db, [ANA], true, null, NOW);
  assert.equal(await users(), 0);
});

test("an empty gateway answers with zeros", async () => {
  const s = await buildStats(env(d1()), NOW);
  assert.equal(s.ranges.all.gateway.requests.total, 0);
  assert.equal(s.ranges.all.gateway.success_rate, null);
  assert.equal(s.launch, null);
  assert.equal(s.daily.length, 1);
});

test("medians as the network's, p95 only from 20 samples, and thinning keeps the shape", () => {
  assert.deepEqual(latencyOf([]), { p50_ms: null, p95_ms: null, n: 0 });
  assert.deepEqual(latencyOf([3, 1, 2, 10]), { p50_ms: 3, p95_ms: null, n: 4 });
  assert.equal(latencyOf(Array.from({ length: 100 }, (_, i) => i + 1)).p95_ms, 95);
  const t = thin(Array.from({ length: 1_001 }, (_, i) => i), 101);
  assert.deepEqual([t.length, t[0], t[50], t[100]], [101, 0, 500, 1_000]);
});

test("an unknown wallet name never stops a sign-in", () => {
  assert.equal(walletTypeSchema.parse(undefined), "other");
  assert.equal(walletTypeSchema.parse("Some Wallet"), "other");
  assert.equal(walletTypeSchema.parse("passkey"), "passkey");
});
