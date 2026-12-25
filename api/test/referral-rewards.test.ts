/** Referral rewards (src/referrals): what counts, the share and the rebate, the caps, taking work back, and paying once. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Hono } from "hono";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";
import { MAINNET_GENESIS_HASH } from "@cusp/sdk/agent-onchain";

import type { Env } from "../src/env";
import { ApiError } from "../src/errors";
import { associatedTokenAddress, decodeTransaction, keySigner, MAX_TX_BYTES, type JsonRpc } from "../src/payments/solana";
import { splitCost } from "../src/pricing";
import { REWARDS, type RewardConfig } from "../src/referrals/config";
import { chainOrigins, readFunders, solSender, tokenSenders, type Origins } from "../src/referrals/origins";
import { dbStore, payoutInstructions, sendPayouts } from "../src/referrals/payouts";
import { registerReferralRoutes } from "../src/referrals/routes";
import { accrueOne, accrueReferrals, cuspFeeBps, dueLines, payableBefore, planPayouts, split } from "../src/referrals/rewards";
import { refreshReferrals } from "../src/referrals/rules";
import { operatorQueue, recruiters } from "../src/referrals/standing";
import { loadStarters, withStarters } from "../src/referrals/starters";
import { routeEndpoints, STARTER_WEIGHT, weightedOrder, type Endpoint } from "../src/routing/route";
import { d1 } from "./support/d1";

const DAY = 86_400_000;
const addr = (b: number) => publicKeyOf({ seed: new Uint8Array(32).fill(b) });
const [ADA, BOB, CAT, BUYER, VERIFIER, FUNDER, BUYER2, MINT] = [1, 2, 3, 4, 5, 6, 7, 8].map(addr) as [string, string, string, string, string, string, string, string];
const env = { VERIFIER_ACCOUNTS: VERIFIER, REFERRAL_MIN_REQUESTS: "1" };
/** UTC noon, so a test's days are whole. */
const T0 = Math.floor(Date.now() / DAY) * DAY + DAY / 2;
const OFFER = JSON.stringify({ feeBps: 300, devShareBps: 100, royaltyBps: 0 });
const cfg: RewardConfig = { ...REWARDS, thresholdTokens: 1000, minPayoutMicro: 1n };

let db: D1Database;
let money: Record<string, bigint>;
let from: Record<string, string[]>;
let origins: Origins;
beforeEach(() => {
  db = d1();
  money = { [BUYER]: 10n ** 12n, [BUYER2]: 10n ** 12n };
  from = {};
  origins = {
    buyer: async (a, owner) => (a.startsWith("x402:") ? { wallets: [a.slice(5)], ownMoney: true } : { wallets: [a, ...(owner ? [owner] : [])], ownMoney: false }),
    funders: async (w) => from[w] ?? [],
    paidIn: async (a) => money[a] ?? 0n,
  };
});

const invite = (invitee: string, referrer = ADA, at = T0 - 10 * DAY) => db.prepare("INSERT INTO referrals (invitee, referrer, code, ip_hash, claimed_at) VALUES (?, ?, 'C', ?, ?)").bind(invitee, referrer, `net-${invitee}`, at).run();
const chain = (provider: string, status: string) => db.prepare("INSERT OR REPLACE INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES (?, ?, ?, '1000', '[]', '{}', 1)").bind(provider, `p-${provider.slice(0, 4)}`, status).run();
let n = 0;
const report = (kind: string, provider: string, body: Record<string, unknown>, at: number) => db.prepare("INSERT INTO verifier_reports (id, kind, at, provider, body, received_at) VALUES (?, ?, ?, ?, ?, ?)").bind(`r${++n}`, kind, at, provider, JSON.stringify(body), at).run();
/** A request served at `at`, recounted by the verifier unless `check` says otherwise. */
async function serve(provider: string, o: { account?: string; at?: number; tokens?: number; basis?: bigint; check?: boolean | null; key?: string } = {}): Promise<string> {
  const id = `q${++n}`;
  const at = o.at ?? T0;
  const basis = o.basis ?? 1_000_000n;
  await db
    .prepare("INSERT INTO requests (id, account, key_hash, provider, model, status, billed_micro, provider_micro, prompt_tokens, completion_tokens, offer, created_at) VALUES (?, ?, ?, ?, 'm', 'ok', ?, ?, ?, 0, ?, ?)")
    .bind(id, o.account ?? BUYER, o.key ?? null, provider, splitCost(basis, { feeBps: 200, devShareBps: 100, royaltyBps: 0 }).total.toString(), basis.toString(), o.tokens ?? 1000, OFFER, at)
    .run();
  if (o.check !== null) await report("audit", provider, { requestId: id, method: "recount", ok: o.check ?? true }, at + 1000);
  return id;
}
const row = (invitee: string) => db.prepare("SELECT invitee, referrer, claimed_at, excluded FROM referrals WHERE invitee = ?").bind(invitee).first<{ invitee: string; referrer: string; claimed_at: number; excluded: string | null }>();
const accrue = async (invitee: string, now: number, c = cfg) => accrueOne({ db, env, origins, now, cfg: c }, (await row(invitee))!);
const state = (invitee: string) => db.prepare("SELECT * FROM referral_rewards WHERE invitee = ?").bind(invitee).first<Record<string, number | string | null>>();
const work = async (id: string) => db.prepare("SELECT * FROM referral_work WHERE request_id = ?").bind(id).first<Record<string, number | string | null>>();
/** BOB, invited by ADA, past probation and over the threshold as of `now`. */
async function graduate(now = T0, invitee = BOB, referrer = ADA) {
  await invite(invitee, referrer);
  await chain(invitee, "active");
  await serve(invitee, { at: now - 1000 });
  await accrue(invitee, now);
  assert.ok((await state(invitee))!.started_at, "the share has started");
}

test("the configured numbers never pay out more than CUSP's fee, on any amount", () => {
  assert.deepEqual([REWARDS.shareBps, REWARDS.rebateBps, REWARDS.thresholdTokens, REWARDS.shareDays, REWARDS.rebateDays], [100, 50, 1_000_000, 180, 30]);
  for (const basis of [0n, 1n, 7n, 49n, 99n, 100n, 12_345n, 10n ** 9n])
    for (const feeBps of [0, 50, 100, 120, 200]) {
      const fee = splitCost(basis, { feeBps, devShareBps: 100, royaltyBps: 0 }).cusp;
      const { share, rebate } = split(basis, fee, { share: REWARDS.shareBps, rebate: REWARDS.rebateBps });
      assert.ok(share + rebate <= fee * 10_000n, `basis ${basis} at ${feeBps} bps`);
      if (feeBps === 200) assert.deepEqual([share, rebate], [basis * 100n, basis * 50n]);
    }
  assert.equal(cuspFeeBps(OFFER), 200);
  assert.equal(cuspFeeBps(JSON.stringify({ feeBps: 800, devShareBps: 100, royaltyBps: 500 })), 200);
  assert.equal(cuspFeeBps(null), 0, "unknown terms pay nothing");
  // Buyer, provider and referrer in one: 3 paid on top per 100, at most 1.5 back.
  const c = splitCost(100_000_000n, { feeBps: 200, devShareBps: 100, royaltyBps: 0 });
  assert.ok(BigInt(REWARDS.shareBps + REWARDS.rebateBps) * 100_000_000n < (c.total - c.provider) * 10_000n);
});

test("only work the verifier passed accrues, once per request", async () => {
  await graduate();
  const passed = await serve(BOB, { at: T0 + 1000 });
  const unchecked = await serve(BOB, { at: T0 + 1000, check: null });
  const failed = await serve(BOB, { at: T0 + 1000, check: false });
  const refunded = await serve(BOB, { at: T0 + 1000 });
  await report("credit", BOB, { requestId: refunded }, T0 + 2000);
  assert.equal(await accrue(BOB, T0 + 5000), 1);
  assert.equal(await accrue(BOB, T0 + 6000), 0, "a request is taken in once");
  assert.equal((await work(passed))!.share_e4, 1_000_000 * 100);
  assert.equal((await work(passed))!.rebate_e4, 1_000_000 * 50);
  for (const id of [unchecked, failed, refunded]) assert.equal(await work(id), null);
  // The check comes in later: the request is picked up then.
  await report("audit", BOB, { requestId: unchecked, method: "recount", ok: true }, T0 + 7000);
  assert.equal(await accrue(BOB, T0 + 8000), 1);
});

test("the share starts at the threshold after probation, and not for what came before", async () => {
  await invite(BOB);
  await chain(BOB, "probation");
  const early = await serve(BOB, { at: T0 - DAY, tokens: 999 });
  await accrue(BOB, T0 - DAY + 5000);
  assert.equal((await state(BOB))!.active_at, null);
  await chain(BOB, "active");
  await accrue(BOB, T0);
  assert.equal((await state(BOB))!.active_at, T0, "the rebate starts when probation is over");
  assert.equal((await state(BOB))!.started_at, null, "999 tokens is short of 1,000");
  const crossing = await serve(BOB, { at: T0 + 1000, tokens: 1 });
  await accrue(BOB, T0 + 5000);
  assert.equal((await state(BOB))!.started_at, T0 + 5000);
  assert.equal((await state(BOB))!.ends_at, T0 + 5000 + 180 * DAY);
  const after = await serve(BOB, { at: T0 + 6000 });
  await accrue(BOB, T0 + 9000);
  assert.deepEqual([(await work(early))!.share_e4, (await work(early))!.rebate_e4], [0, 0]);
  assert.deepEqual([(await work(crossing))!.share_e4, (await work(crossing))!.rebate_e4], [0, 1_000_000 * 50]);
  assert.equal((await work(after))!.share_e4, 1_000_000 * 100);
});

test("tokens over the threshold do not start the share while the provider is on probation", async () => {
  await invite(BOB);
  await chain(BOB, "probation");
  await serve(BOB, { tokens: 50_000 });
  await accrue(BOB, T0 + 5000);
  assert.equal((await state(BOB))!.started_at, null);
});

test("the share ends after 180 days and the rebate after 30", async () => {
  await graduate();
  const at = [29, 31, 179, 181].map((d) => T0 + d * DAY);
  const ids = [];
  for (const t of at) {
    ids.push(await serve(BOB, { at: t }));
    await accrue(BOB, t + 5000);
  }
  const got = [];
  for (const id of ids) got.push([(await work(id))!.share_e4, (await work(id))!.rebate_e4]);
  assert.deepEqual(got, [[1e8, 5e7], [1e8, 0], [1e8, 0], [0, 0]]);
});

test("nobody earns by buying from themselves, their funder or on free credits", async () => {
  await graduate();
  await db.prepare("INSERT INTO accounts (id, created_at, ip_hash) VALUES (?, 1, ?)").bind(BUYER2, `net-${BOB}`).run();
  await db.prepare("INSERT INTO api_keys (hash, account, prefix, name, created_at) VALUES ('kh', ?, 'p', 'agent', 1)").bind(ADA).run();
  from = { [ADA]: [FUNDER], [CAT]: [FUNDER], [addr(20)]: [BOB], [addr(22)]: [addr(23)] };
  money = { ...money, [CAT]: 10n ** 9n, [addr(20)]: 10n ** 9n, [addr(21)]: 0n, [addr(22)]: 1_030_000n };
  const cases: [string, string, string | undefined][] = [
    ["own_wallet", ADA, undefined], // the referrer buys
    ["own_wallet", BOB, undefined], // the provider buys from itself
    ["own_wallet", `x402:${ADA}`, undefined], // the referrer pays per request
    ["own_wallet", addr(24), "kh"], // an agent the referrer owns
    ["same_network", BUYER2, undefined],
    ["shared_funds", CAT, undefined], // funded by the wallet that funded the referrer
    ["shared_funds", addr(20), undefined], // funded by the provider
    ["free_credits", addr(21), undefined], // starter credits only
    ["verifier", VERIFIER, undefined],
  ];
  const ids: string[] = [];
  for (const [, account, key] of cases) ids.push(await serve(BOB, { at: T0 + 1000, account, key }));
  // Paid in 1.03: the first request is covered, the second is on free credits.
  const covered = await serve(BOB, { at: T0 + 1000, account: addr(22) });
  const over = await serve(BOB, { at: T0 + 2000, account: addr(22) });
  await accrue(BOB, T0 + 5000);
  for (const [i, [why]] of cases.entries()) {
    const w = (await work(ids[i]!))!;
    assert.deepEqual([w.left_out, w.share_e4, w.rebate_e4], [why, 0, 0], cases[i]!.join(" "));
  }
  assert.equal((await work(covered))!.left_out, null);
  assert.equal((await work(over))!.left_out, "free_credits");
  const later = await serve(BOB, { at: T0 + 6000, account: addr(22) });
  await accrue(BOB, T0 + 9000);
  assert.equal((await work(later))!.left_out, "free_credits", "what was already counted uses up what was paid in");
});

test("work left out does not bring the threshold closer, and a buyer nobody can place waits", async () => {
  await invite(BOB);
  await chain(BOB, "active");
  await serve(BOB, { account: ADA, tokens: 5000 });
  const id = await serve(BOB, { account: CAT, tokens: 5000 });
  money[CAT] = 10n ** 9n;
  const known = origins.funders;
  origins.funders = async (w) => (w === CAT ? null : known(w));
  await accrue(BOB, T0 + 5000);
  assert.equal((await state(BOB))!.started_at, null);
  assert.equal(await work(id), null);
  origins.funders = known;
  await accrue(BOB, T0 + 9000);
  assert.ok((await state(BOB))!.started_at);
});

test("a buyer nobody can place does not hold up the others, however much it buys", async () => {
  await invite(BOB);
  await chain(BOB, "active");
  // More of the unknown buyer's requests than one page holds, all older than the known buyer's.
  for (let i = 0; i < 520; i++) await serve(BOB, { account: CAT, at: T0 - DAY + i });
  const id = await serve(BOB, { at: T0 });
  money[CAT] = 10n ** 12n;
  const known = origins.funders;
  origins.funders = async (w) => (w === CAT ? null : known(w));
  assert.equal(await accrue(BOB, T0 + 5000), 1);
  assert.equal((await work(id))!.left_out, null);
  origins.funders = known;
  assert.equal(await accrue(BOB, T0 + 9000), 500);
  assert.equal(await accrue(BOB, T0 + 9001), 20);
});

test("one owner on both sides stops everything and takes it all back", async () => {
  await graduate();
  const id = await serve(BOB, { at: T0 + 1000 });
  await accrue(BOB, T0 + 5000);
  from = { [ADA]: [FUNDER], [BOB]: [FUNDER] };
  await accrue(BOB, T0 + 9000);
  assert.equal((await row(BOB))!.excluded, "shared_funds");
  assert.equal((await state(BOB))!.stop_reason, "same_owner");
  assert.equal((await work(id))!.void_reason, "same_owner");
  assert.deepEqual(await dueLines(db, T0 + 100 * DAY), []);
});

test("a flag from the verifier stops rewards for good and takes back the week before it", async () => {
  await graduate(T0);
  const old = await serve(BOB, { at: T0 + DAY });
  await accrue(BOB, T0 + DAY + 5000);
  const recent = await serve(BOB, { at: T0 + 9 * DAY });
  await accrue(BOB, T0 + 9 * DAY + 5000);
  await report("endpoint", BOB, { flags: ["canary_suspect"] }, T0 + 9 * DAY);
  await accrue(BOB, T0 + 9 * DAY + 6000);
  assert.equal((await state(BOB))!.stopped_at, null, "suspicion alone stops nothing");
  await report("endpoint", BOB, { flags: ["difr_band"] }, T0 + 10 * DAY);
  await accrue(BOB, T0 + 10 * DAY);
  assert.equal((await state(BOB))!.stop_reason, "flagged");
  assert.equal((await work(old))!.voided_at, null);
  assert.equal((await work(recent))!.void_reason, "flagged");
  // Cleared later: still stopped.
  await report("endpoint", BOB, { flags: [] }, T0 + 11 * DAY);
  const after = await serve(BOB, { at: T0 + 11 * DAY });
  assert.equal(await accrue(BOB, T0 + 11 * DAY + 5000), 0);
  assert.equal(await work(after), null);
});

test("payouts wait a full review day, happen once a day, and carry less than the minimum forward", async () => {
  await graduate();
  await serve(BOB, { at: T0 + 1000 });
  await accrue(BOB, T0 + 5000);
  const c = { ...cfg, minPayoutMicro: 6000n };
  // T0 is noon of day D: its work is paid once D+1 is over.
  assert.deepEqual(await planPayouts(db, T0 + DAY, c), []);
  const later = T0 + 1.6 * DAY;
  assert.equal(payableBefore(later), Math.floor(T0 / DAY) + 1);
  assert.deepEqual((await planPayouts(db, later, c)).map((p) => [p.payee, p.amountMicro]), [[ADA, 10_000n]], "BOB's 0.005 USDC rebate is under the minimum and waits");
  assert.deepEqual(await planPayouts(db, later, c), []);
  await serve(BOB, { at: T0 + DAY });
  await accrue(BOB, T0 + DAY + 5000);
  const next = await planPayouts(db, later + DAY, c);
  assert.deepEqual(next.map((p) => [p.payee, p.amountMicro]).sort(), [[ADA, 10_000n], [BOB, 10_000n]].sort());
  const line = await db.prepare("SELECT tokens, basis_micro, amount_micro FROM referral_payout_lines WHERE role = 'referrer' ORDER BY day DESC").first();
  assert.deepEqual({ ...line }, { tokens: 1000, basis_micro: 1_000_000, amount_micro: 10_000 });
});

test("rewards too small for a whole micro-USDC add up", async () => {
  await graduate();
  for (let i = 0; i < 10; i++) await serve(BOB, { at: T0 + 1000 + i, basis: 35n });
  await accrue(BOB, T0 + 5000);
  assert.deepEqual((await planPayouts(db, T0 + 2 * DAY, cfg)).map((p) => [p.payee, p.amountMicro]), [[ADA, 3n], [BOB, 1n]]);
});

test("work refunded after it was paid comes off the referrer's other invites", async () => {
  await graduate();
  await graduate(T0, CAT);
  const bad = await serve(BOB, { at: T0 + 1000 });
  await accrue(BOB, T0 + 5000);
  assert.equal((await planPayouts(db, T0 + 2 * DAY, cfg)).find((p) => p.payee === ADA)!.amountMicro, 10_000n);
  await report("credit", BOB, { requestId: bad }, T0 + 2 * DAY);
  await accrue(BOB, T0 + 2 * DAY);
  await serve(CAT, { at: T0 + 2 * DAY, basis: 3_000_000n });
  await accrue(CAT, T0 + 2 * DAY + 5000);
  assert.equal((await planPayouts(db, T0 + 4 * DAY, cfg)).find((p) => p.payee === ADA)!.amountMicro, 20_000n, "30,000 earned less the 10,000 taken back");
  assert.deepEqual((await dueLines(db, T0 + 4 * DAY)).filter((l) => l.payee === ADA), []);
});

test("a referrer is paid at most the cap in 30 days, and the rest waits", async () => {
  await graduate();
  await graduate(T0, CAT);
  for (const p of [BOB, CAT]) {
    await serve(p, { at: T0 + 1000, basis: 100_000_000n });
    await accrue(p, T0 + 5000);
  }
  const c = { ...cfg, capMicro: 1_500_000n };
  const ada = async (now: number) => (await planPayouts(db, now, c)).filter((p) => p.payee === ADA).map((p) => p.amountMicro);
  assert.deepEqual(await ada(T0 + 2 * DAY), [1_500_000n]);
  assert.deepEqual(await ada(T0 + 3 * DAY), [], "the cap is used up");
  assert.deepEqual(await ada(T0 + 33 * DAY), [500_000n], "the rest follows once the window has moved on");
});

test("two runs at once plan one payout", async () => {
  await graduate();
  await serve(BOB, { at: T0 + 1000 });
  await accrue(BOB, T0 + 5000);
  const both = await Promise.all([planPayouts(db, T0 + 2 * DAY, cfg), planPayouts(db, T0 + 2 * DAY, cfg)]);
  assert.equal(both.flat().filter((p) => p.payee === ADA).length, 1);
  assert.deepEqual({ ...(await db.prepare("SELECT SUM(amount_micro) AS lines, (SELECT SUM(amount_micro) FROM referral_payouts) AS payouts FROM referral_payout_lines").first()) }, { lines: 15_000, payouts: 15_000 });
});

/* ---------- paying ---------- */

const payer = keySigner(new Uint8Array(32).fill(9));
function fakeRpc(o: { genesis?: string; confirm?: boolean; statuses?: Record<string, unknown>; height?: number; have?: bigint } = {}) {
  const sent: string[] = [];
  const rpc = {
    url: "http://127.0.0.1:8899",
    sent,
    call: async (m: string, params: unknown[]) => {
      if (m === "getGenesisHash") return o.genesis ?? "local";
      if (m === "getBlockHeight") return o.height ?? 0;
      if (m === "getSignatureStatuses") return { value: [o.statuses?.[(params[0] as string[])[0]!] ?? null] };
      throw new Error(m);
    },
    getLatestBlockhash: async () => ({ blockhash: addr(30 + sent.length), lastValidBlockHeight: 100 }),
    getTokenBalance: async () => o.have ?? 10n ** 9n,
    sendTransaction: async (wire: Uint8Array) => (sent.push(Buffer.from(wire).toString("base64")), "sig"),
    confirm: async () => {
      if (o.confirm === false) throw new Error("not confirmed in time");
    },
  };
  return rpc as unknown as JsonRpc & { sent: string[] };
}
async function planned() {
  await graduate();
  await serve(BOB, { at: T0 + 1000 });
  await accrue(BOB, T0 + 5000);
  await planPayouts(db, T0 + 2 * DAY, { ...cfg, minPayoutMicro: 6000n });
  return dbStore(db);
}

test("a payout is one USDC transfer to the wallet's own token account, and never on mainnet", async () => {
  const store = await planned();
  const [p] = await store.open();
  const [, transfer] = payoutInstructions(payer.publicKey, p!, MINT);
  assert.equal(transfer!.keys[2]!.pubkey, associatedTokenAddress(MINT, ADA));
  assert.equal(new DataView(transfer!.data.buffer, transfer!.data.byteOffset).getBigUint64(1, true), 10_000n);
  await assert.rejects(sendPayouts(store, fakeRpc({ genesis: MAINNET_GENESIS_HASH }), payer, MINT), /devnet only/);
  assert.equal((await store.open())[0]!.signature, null);
  const rpc = fakeRpc();
  const r = await sendPayouts(store, rpc, payer, MINT);
  assert.deepEqual(r.map((x) => [x.payee, x.state, x.amountMicro]), [[ADA, "paid", "10000"]]);
  assert.equal(rpc.sent.length, 1);
  const wire = Uint8Array.from(Buffer.from(rpc.sent[0]!, "base64"));
  assert.ok(wire.length < MAX_TX_BYTES);
  assert.ok(decodeTransaction(wire));
  assert.deepEqual(await store.open(), []);
  assert.deepEqual(await sendPayouts(store, rpc, payer, MINT), []);
});

test("a payout whose confirmation was lost is looked up, not sent again", async () => {
  const store = await planned();
  const lost = fakeRpc({ confirm: false });
  assert.equal((await sendPayouts(store, lost, payer, MINT))[0]!.state, "failed");
  const sig = (await store.open())[0]!.signature!;
  assert.ok(sig, "the signature was stored before sending");
  // Still in flight: wait.
  const waiting = fakeRpc({ height: 100 });
  assert.equal((await sendPayouts(store, waiting, payer, MINT))[0]!.state, "waiting");
  // Landed: settle.
  const landed = fakeRpc({ statuses: { [sig]: { err: null, confirmationStatus: "finalized" } } });
  assert.deepEqual((await sendPayouts(store, landed, payer, MINT)).map((x) => [x.state, x.signature]), [["paid", sig]]);
  assert.equal(waiting.sent.length + landed.sent.length, 0);
});

test("a payout that can no longer land is rebuilt, by one run only", async () => {
  const store = await planned();
  await sendPayouts(store, fakeRpc({ confirm: false }), payer, MINT);
  const [stale] = await store.open();
  const rpc = fakeRpc({ height: 101 });
  assert.equal((await sendPayouts(store, rpc, payer, MINT))[0]!.state, "paid");
  assert.equal(rpc.sent.length, 1);
  assert.equal(await store.claim(stale!, "other", 1), false, "a run that read the old signature cannot take it");
});

test("a payout the account cannot cover stays open and is not signed", async () => {
  const store = await planned();
  const [r] = await sendPayouts(store, fakeRpc({ have: 5n }), payer, MINT);
  assert.equal(r!.state, "failed");
  assert.match(r!.detail!, /holds 5 micro-USDC/);
  assert.equal((await store.open())[0]!.signature, null);
});

/* ---------- who a buyer is ---------- */

const moved = (keys: string[], pre: number[], post: number[], tokens: [string, string, string][] = []) => ({
  transaction: { message: { accountKeys: keys.map((pubkey) => ({ pubkey })) } },
  meta: { err: null, preBalances: pre, postBalances: post, preTokenBalances: tokens.map(([owner, a]) => ({ owner, mint: MINT, uiTokenAmount: { amount: a } })), postTokenBalances: tokens.map(([owner, , b]) => ({ owner, mint: MINT, uiTokenAmount: { amount: b } })) },
});

test("a wallet's funders are who sent its first SOL and its USDC, without shared faucets and CUSP itself", async () => {
  const first = moved([FUNDER, BUYER], [100, 0], [40, 55]);
  assert.equal(solSender(first, BUYER), FUNDER);
  assert.equal(solSender(first, CAT), null);
  const usdc = moved([CAT, BUYER], [10, 10], [5, 10], [[CAT, "100", "40"], [BUYER, "0", "60"]]);
  assert.deepEqual(tokenSenders(usdc, BUYER, MINT), [CAT]);
  const busy = new Set<string>();
  const rpc = {
    call: async (m: string, [a]: unknown[]) => {
      if (m === "getTransaction") return a === "s-first" ? first : usdc;
      if (a === BUYER) return [{ signature: "s-last", err: null }, { signature: "s-first", err: null }];
      if (a === associatedTokenAddress(MINT, BUYER)) return [{ signature: "s-usdc", err: null }, { signature: "s-bad", err: {} }];
      return busy.has(a as string) ? Array(1000).fill({ signature: "x", err: null }) : [];
    },
  } as unknown as JsonRpc;
  assert.deepEqual(await readFunders(rpc, BUYER, [MINT], new Set()), [FUNDER, CAT].sort());
  assert.deepEqual(await readFunders(rpc, BUYER, [MINT], new Set([CAT])), [FUNDER]);
  busy.add(FUNDER);
  assert.deepEqual(await readFunders(rpc, BUYER, [MINT], new Set()), [CAT]);
});

test("being paid by CUSP does not make two providers look like one owner", async () => {
  // The payout script's wallet, which this gateway was never told about, paid both of them.
  const usdc = moved([FUNDER, ADA], [10, 10], [5, 10], [[FUNDER, "100", "40"], [ADA, "0", "60"]]);
  const rpc = { call: async (m: string, [a]: unknown[]) => (m === "getTransaction" ? usdc : a === associatedTokenAddress(MINT, ADA) ? [{ signature: "s-payout", err: null }] : []) } as unknown as JsonRpc;
  const read = async () => (await chainOrigins({ db, rpc, mints: [MINT], ours: [] }).funders(ADA))!;
  assert.deepEqual(await read(), [FUNDER], "any other sender is a funder");
  await db.prepare("DELETE FROM wallet_origins").run();
  await db.prepare("INSERT INTO referral_payouts (id, payee, day, amount_micro, signature, created_at) VALUES ('p', ?, 1, 60, 's-payout', 1)").bind(ADA).run();
  assert.deepEqual(await read(), []);
});

test("accounts, pay-per-request payers and channels are told apart; free credits are not money paid in", async () => {
  await db.prepare("INSERT INTO accounts (id, created_at) VALUES (?, 1)").bind(BUYER).run();
  await db.prepare("INSERT INTO deposits (signature, account, mint, amount_micro, created_at, credited_at) VALUES ('d1', ?1, 'm', '500', 1, 1), ('d2', ?1, 'm', '900', 1, NULL)").bind(BUYER).run();
  const o = chainOrigins({ db, rpc: null, mints: [], ours: [], channelSpent: async () => 40n });
  assert.deepEqual(await o.buyer(BUYER, null), { wallets: [BUYER], ownMoney: false });
  assert.deepEqual(await o.buyer(`x402:${CAT}`, null), { wallets: [CAT], ownMoney: true });
  assert.equal(await o.buyer(FUNDER, null), null, "a channel is unknown until its payer is read");
  await db.prepare("INSERT INTO wallet_origins (wallet, funders, checked_at) VALUES (?, ?, 1)").bind(FUNDER, JSON.stringify([CAT])).run();
  const again = chainOrigins({ db, rpc: null, mints: [], ours: [] });
  assert.deepEqual(await again.buyer(FUNDER, ADA), { wallets: [CAT, ADA], ownMoney: true });
  const recorded = chainOrigins({ db, rpc: null, mints: [], ours: [], channelPayer: async () => BUYER });
  assert.deepEqual(await recorded.buyer(addr(50), null), { wallets: [BUYER], ownMoney: true }, "the payer kept at attach needs no chain read");
  assert.equal(await o.paidIn(BUYER), 540n);
  assert.equal(await o.funders(BUYER), null, "no chain to ask");
});

/* ---------- the other incentives ---------- */

test("the cron marks providers short of their first requests, and only until they have them", async () => {
  await invite(BOB);
  await chain(BOB, "probation");
  await invite(CAT);
  await chain(CAT, "active");
  await refreshReferrals(db, { ...env, REFERRAL_MIN_REQUESTS: "2" });
  assert.deepEqual([...(await loadStarters(db, 0, true))], [BOB]);
  await serve(BOB);
  await serve(BOB);
  await refreshReferrals(db, { ...env, REFERRAL_MIN_REQUESTS: "2" });
  assert.equal((await loadStarters(db, 0, true)).size, 0);
});

test("starter priority tips a near tie and nothing more", () => {
  const ep = (provider: string, o: Partial<Endpoint> = {}): Endpoint => ({ provider, signer: provider, name: provider, operator: "independent", model: "m", manifestRoot: "r", quantization: "int4", contextLength: 8192, maxOutput: 4096, supports: { tools: false, json: false, reasoning: false }, price: { priceIn: 100n, priceOut: 100n, priceCached: 50n }, offerVersion: 1, status: "probation", tier: "signed", scoreBps: 9000, capacity: 4, inflight: 0, ttftP50Ms: null, tpsP50: null, ...o });
  // The draw at r: first when r is under its share of the weight.
  const firstAt = (eps: Endpoint[], r: number) => weightedOrder(eps, () => r)[0]!.provider;
  const plain = [ep("new"), ep("old")];
  const [boosted] = withStarters([ep("new")], new Set(["new"]));
  assert.equal(boosted!.starter, true);
  assert.equal(firstAt(plain, 0.52), "old");
  assert.equal(firstAt([boosted!, ep("old")], 0.52), "new");
  assert.equal(firstAt([boosted!, ep("old")], STARTER_WEIGHT / (1 + STARTER_WEIGHT) + 0.01), "old", "it never takes more than its bounded share");
  assert.equal(firstAt([{ ...boosted!, weight: 0.25 }, ep("old")], 0.21), "old", "no lead once the verifier cut its weight");
  // Held back is held back: a failing check or a used-up probation cap.
  const f = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
  const r = routeEndpoints([{ ...boosted!, held: "probation cap" }, ep("old")], undefined, { tools: false, json: false, contextNeeded: 100, maxTokens: 10 }, f, () => 0);
  assert.deepEqual(r.endpoints.map((e) => e.provider), ["old"]);
  assert.equal(withStarters([ep("new", { status: "active" })], new Set(["new"]))[0]!.starter, undefined);
});

test("the leaderboard ranks by counted invites, and those come first in the operator queue", async () => {
  await invite(BOB, ADA);
  await invite(CAT, ADA);
  await invite(BUYER, BUYER2);
  await db.prepare("UPDATE referrals SET counted_at = 5").run();
  await db.prepare("UPDATE referrals SET excluded = 'same_network' WHERE invitee = ?").bind(CAT).run();
  for (const p of [ADA, BOB, CAT, BUYER, BUYER2]) await chain(p, p === ADA ? "probation" : "active");
  await serve(BUYER, { account: addr(40), tokens: 700 });
  money[addr(40)] = 10n ** 9n;
  await accrue(BUYER, T0 + 5000);
  assert.deepEqual((await recruiters(db)).map((r) => [r.rank, r.provider, r.counted, r.tokens]), [[1, BUYER2, 1, 700], [2, ADA, 1, 0]]);
  const q = await operatorQueue(db, new Set([CAT]));
  assert.deepEqual(q.slice(0, 2).map((x) => [x.provider, x.priority]), [[BUYER2, true], [ADA, true]], "priority goes before being further along");
  assert.deepEqual(q.slice(2).map((x) => x.priority), [false, false]);
  assert.ok(!q.some((x) => x.provider === CAT), "house providers are not in the queue");
});

/* ---------- routes ---------- */

const app = new Hono<{ Bindings: Env }>();
app.onError((e, c) => (e instanceof ApiError ? c.json({ code: e.code }, e.status as 400) : c.json({ code: "error", message: String(e) }, 500)));
registerReferralRoutes(app, {
  session: async (c) => c.req.header("authorization") ?? "",
  ipHash: async () => "ip",
  admin: async (c) => {
    if (c.req.header("authorization") !== "admin") throw new ApiError(401, "authentication_error", "unauthorized", "admin only");
  },
});
const call = async (method: string, path: string, as?: string, body?: unknown) => {
  const r = await app.request(`http://x${path}`, { method, headers: as ? { authorization: as } : {}, ...(body ? { body: JSON.stringify(body) } : {}) }, { DB: db, ...env } as unknown as Env);
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

test("the pages read the program, the progress, the money and the badge from one place", async () => {
  const p = await call("GET", "/v1/referrals/program");
  assert.equal(p.status, 200);
  assert.deepEqual([p.body.currency, p.body.share_bps, p.body.rebate_bps, p.body.fee_bps, p.body.threshold_tokens, p.body.cap_micro], ["devnet USDC", 100, 50, 200, 1_000_000, "1000000000"]);
  const store = await planned();
  await sendPayouts(store, fakeRpc(), payer, MINT);
  await db.prepare("UPDATE referrals SET counted_at = 1000").run();
  const ada = (await call("GET", `/v1/providers/${ADA}/referrals`)).body;
  assert.deepEqual(ada.recruiter, { rank: 1, of: 1, counted: 1, tokens: 2000, priority: true });
  assert.deepEqual([ada.earned_micro, ada.paid_micro, ada.payouts.length, ada.payouts[0].lines[0].role], ["10000", "10000", 1, "referrer"]);
  assert.ok(ada.payouts[0].signature);
  const inv = ada.invites[0].rewards;
  assert.deepEqual([inv.tokens, inv.earned_micro, inv.paid_micro, inv.rebate.earned_micro, inv.rebate.paid_micro], [2000, "10000", "10000", "5000", "0"]);
  assert.equal((await call("GET", `/v1/providers/${BOB}/referrals`)).body.invited_by.rewards.rebate.earned_micro, "5000");
  assert.equal((await call("GET", "/v1/referrals/leaderboard")).body.data[0].provider, ADA);
  const rec = (await call("GET", "/v1/referrals/records")).body.data[0];
  assert.deepEqual([rec.referrer, rec.invitee, rec.signature], [ADA, BOB, null]);
  assert.deepEqual(JSON.parse(rec.outcome), { kind: "referral", lane: "spot", cuspProvider: ADA, invited: BOB, correctRequests: 1, at: 1 });
});

test("only an admin runs, claims or settles payouts", async () => {
  for (const [m, path] of [["POST", "/v1/admin/referrals/run"], ["GET", "/v1/admin/referrals/payouts"], ["POST", "/v1/admin/referrals/payouts/claim"], ["POST", "/v1/admin/referrals/payouts/settle"], ["POST", "/v1/admin/referrals/records"]] as const) assert.equal((await call(m, path, ADA, m === "POST" ? {} : undefined)).status, 401, path);
  assert.equal((await call("GET", "/v1/admin/referrals/payouts", "admin")).status, 200);
});

test("the cron takes the referral it looked at longest ago first", async () => {
  await invite(BOB);
  await invite(CAT);
  await invite(BUYER);
  await accrueReferrals({ db, env, origins, now: T0 });
  await accrueReferrals({ db, env, origins, now: T0 + 1 });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM referral_rewards").first<{ n: number }>())!.n, 3);
});
