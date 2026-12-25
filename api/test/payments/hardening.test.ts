/** Findings of the December 2026 security review in the payment core (docs/security/review-2026-12.md). */
import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";

import { CHANNEL_ACCOUNT_LEN, PAYMENT_CHANNELS_PROGRAM } from "../../src/payments/channels";
import { ChannelSessionCore } from "../../src/payments/channel-session";
import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { GONE_AFTER_MISSES, Leg2Operator, OPEN_EXPIRES_MS } from "../../src/payments/leg2";
import { OpsCore } from "../../src/payments/ops-core";
import { ProviderLedgerCore } from "../../src/payments/provider-ledger";
import { keySigner, type SolanaRpc } from "../../src/payments/solana";
import { MemoryStorage } from "../../src/payments/storage";
import type { HoldResult } from "../../src/payments/types";

const code = (r: HoldResult) => (r.ok ? "ok" : r.code);
const P = encodeBase58(new Uint8Array(32).fill(9));

/** Storage that dies after `n` writes, as a Durable Object can. */
class Crashing extends MemoryStorage {
  left = Infinity;
  private tick() {
    if (this.left-- <= 0) throw new Error("crash");
  }
  async put<T>(k: string, v: T) {
    this.tick();
    return super.put(k, v);
  }
  async putAll(e: Record<string, unknown>) {
    this.tick();
    return super.putAll(e);
  }
  async delete(k: string) {
    this.tick();
    return super.delete(k);
  }
}

test("a crash at any write of a capture never charges twice when it is retried", async () => {
  for (let n = 0; n < 4; n++) {
    const storage = new Crashing();
    const core = new ChannelSessionCore(storage);
    await core.ensure("a");
    await core.grantStarter("1000");
    await core.hold("r", "500");
    storage.left = n;
    await core.capture("r", "300").catch(() => undefined);
    storage.left = Infinity;
    const again = await core.capture("r", "300");
    assert.ok(again.ok);
    assert.equal((await core.view()).spentMicro, "300", `crash after ${n} writes`);
    assert.equal((await core.spentToday()).totalMicro, "300");
  }
});

test("a crash at any write of a provider credit never pays twice when it is retried", async () => {
  for (let n = 0; n < 3; n++) {
    const storage = new Crashing();
    const led = new ProviderLedgerCore(storage, { routerKey: { seed: new Uint8Array(32).fill(5) } });
    await led.ensure(P);
    storage.left = n;
    await led.credit("r", "100").catch(() => undefined);
    storage.left = Infinity;
    await led.credit("r", "100");
    assert.equal((await led.snapshot()).owedMicro, "100", `crash after ${n} writes`);
  }
});

test("parallel requests cannot pass the daily cap together, and the cap resets at 00:00 UTC", async () => {
  let now = Date.UTC(2026, 11, 24, 23, 50);
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => now });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const caps = { dailyMicro: "1000" };
  const rs = await Promise.all(["1", "2", "3", "4"].map((id) => core.hold(id, "400", null, { caps })));
  assert.deepEqual(rs.map(code), ["ok", "ok", "daily_cap", "daily_cap"]);
  await core.capture("1", "400");
  await core.release("2");
  assert.equal(code(await core.hold("5", "601", null, { caps })), "daily_cap", "billed amounts count after the hold is gone");
  assert.equal(code(await core.hold("6", "600", null, { caps })), "ok");
  await core.release("6");
  now += 20 * 60_000;
  assert.equal(code(await core.hold("7", "1000", null, { caps })), "ok", "a new day");
});

test("an API key's own cap binds that key only", async () => {
  const core = new ChannelSessionCore(new MemoryStorage());
  await core.ensure("a");
  await core.grantStarter("1000000");
  const small = { dailyMicro: "10000", key: "k1", keyDailyMicro: "500" };
  assert.equal(code(await core.hold("1", "400", null, { caps: small })), "ok");
  assert.equal(code(await core.hold("2", "200", null, { caps: small })), "key_cap", "live holds count");
  await core.capture("1", "400");
  assert.equal(code(await core.hold("3", "200", null, { caps: small })), "key_cap");
  assert.equal(code(await core.hold("4", "100", null, { caps: small })), "ok");
  assert.equal(code(await core.hold("5", "2000", null, { caps: { dailyMicro: "10000", key: "k2", keyDailyMicro: null } })), "ok", "a key without a cap has the account's");
});

test("a key's total cap holds across days and under parallel requests, and counts what it cost, not the hold", async () => {
  let now = Date.UTC(2026, 11, 24, 12);
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => now });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const caps = { dailyMicro: "10000", key: "k1", keyTotalMicro: "1000" };
  const rs = await Promise.all(["1", "2", "3"].map((id) => core.hold(id, "400", null, { caps })));
  assert.deepEqual(rs.map(code), ["ok", "ok", "key_total_cap"]);
  assert.deepEqual(rs[1]!.ok && rs[1]!.key, { todayMicro: "0", totalMicro: "0", heldMicro: "800" });
  await core.capture("1", "300");
  await core.capture("1", "300");
  await core.release("2");
  now += 86_400_000;
  assert.deepEqual((await core.keySpend(["k1"])).k1, { todayMicro: "0", totalMicro: "300", heldMicro: "0", whole: false }, "a replayed capture counts once");
  assert.equal(code(await core.hold("4", "701", null, { caps })), "key_total_cap", "a new day does not reset it");
  assert.equal(code(await core.hold("5", "700", null, { caps })), "ok");
  assert.equal(code(await core.hold("6", "5000", null, { caps: { dailyMicro: "10000", key: "k2" } })), "ok", "another key is not bound");
});

test("spend from before the ledger kept key totals is added once", async () => {
  const core = new ChannelSessionCore(new MemoryStorage());
  await core.ensure("a");
  await core.grantStarter("1000000");
  const caps = { key: "old", keyTotalMicro: "1000" };
  await core.hold("1", "100", null, { caps });
  await core.capture("1", "100");
  // The records hold 700 from before and the 100 just billed.
  await core.seedKeys({ old: "800" });
  await core.seedKeys({ old: "9999" });
  assert.deepEqual((await core.keySpend(["old"])).old, { todayMicro: "100", totalMicro: "800", heldMicro: "0", whole: true });
  assert.equal(code(await core.hold("2", "201", null, { caps })), "key_total_cap");
});

const flush = () => new Promise((r) => setTimeout(r, 5));

test("a manual settlement run during the alarm's pass joins it instead of running beside it", async () => {
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
  let ticks = 0;
  const operator = { tick: async () => (ticks++, await flush(), []) } as unknown as Leg2Operator;
  const ops = new OpsCore(new MemoryStorage(), { leg2: { operator, ledger: engine }, leg1: null });
  await engine.creditProvider(P, 5n, "r1");
  await ops.wantProvider(P);
  const [a, b] = await Promise.all([ops.pass(), ops.pass()]);
  assert.equal(ticks, 1);
  assert.equal(a, b);
  await ops.pass();
  assert.equal(ticks, 2, "the next pass runs");
});

/** A chain with one switch: whether confirmations arrive. Every transaction sent lands and creates a channel. */
function chain() {
  const accounts = new Map<string, { owner: string; data: Uint8Array }>();
  const c = { sent: 0, confirms: true, lands: true, hide: false, pendingChannel: null as string | null, accounts };
  const account = (deposit: bigint, settled = 0n) => {
    const data = new Uint8Array(CHANNEL_ACCOUNT_LEN);
    data[0] = 1;
    const v = new DataView(data.buffer);
    v.setBigUint64(12, deposit, true);
    v.setBigUint64(20, settled, true);
    return { owner: PAYMENT_CHANNELS_PROGRAM, data };
  };
  const rpc = {
    getAccountInfo: async (a: string) => (c.hide ? null : (accounts.get(a) ?? null)),
    getLatestBlockhash: async () => ({ blockhash: encodeBase58(new Uint8Array(32).fill(3)), lastValidBlockHeight: 1 }),
    getSlot: async () => 1000,
    sendTransaction: async () => (c.sent++, "sig"),
    confirm: async () => {
      if (!c.confirms) throw new Error("confirmation timed out");
    },
  } as unknown as SolanaRpc;
  return { c, rpc, account };
}

function leg2(now: () => number) {
  const { c, rpc, account } = chain();
  const store = new MemoryStorage();
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
  const treasury = keySigner(new Uint8Array(32).fill(6));
  const make = () => new Leg2Operator(engine, { rpc, treasury, feePayer: treasury, routerSigner: encodeBase58(new Uint8Array(32).fill(7)), mint: encodeBase58(new Uint8Array(32).fill(8)), treasuryOwner: treasury.publicKey, store, now });
  const opening = () => (store.dump() as Record<string, { channel: string; deposit: string } | undefined>)[`opening:${P}`];
  return { c, account, engine, make, opening };
}

test("an open that landed without a confirmation is adopted, not paid for again", async () => {
  let now = 1_000_000;
  const { c, account, engine, make, opening } = leg2(() => now);
  await engine.creditProvider(P, 1000n, "r1");
  c.confirms = false;
  assert.equal((await make().tick(P))[0]!.kind, "error");
  assert.equal(c.sent, 1);
  // A restarted operator that cannot see the channel yet waits rather than opening another.
  assert.equal((await make().tick(P))[0]!.kind, "opening");
  assert.equal(c.sent, 1);
  const o = opening()!;
  c.accounts.set(o.channel, account(BigInt(o.deposit)));
  const [ev] = await make().tick(P);
  assert.deepEqual([ev!.kind, ev!.channel, ev!.detail.adopted], ["opened", o.channel, true]);
  assert.equal(c.sent, 1, "one deposit");
  assert.equal(opening(), undefined);

  // One that never landed is retried once it cannot land any more.
  const two = leg2(() => now);
  await two.engine.creditProvider(P, 1000n, "r1");
  two.c.confirms = false;
  await two.make().tick(P);
  now += OPEN_EXPIRES_MS;
  two.c.confirms = true;
  assert.equal((await two.make().tick(P))[0]!.kind, "opened");
  assert.equal(two.c.sent, 2);
});

test("a channel that vanished is not paid out a second time through the next one", async () => {
  const { c, account, engine, make } = leg2(() => 1);
  await engine.creditProvider(P, 1000n, "r1");
  const [ev] = await make().tick(P);
  const deposit = BigInt(ev!.detail.deposit as string);
  c.accounts.set(ev!.channel!, account(deposit));
  assert.equal((await engine.providerLedger(P)).channel!.signedMicro, "1000");
  // One bad RPC answer changes nothing.
  c.hide = true;
  assert.equal((await make().tick(P))[0]!.kind, "missing");
  c.hide = false;
  await make().tick(P);
  assert.equal((await engine.providerLedger(P)).channel!.status, "open");
  // The provider settled everything, closed and reclaimed the account while the loop was not looking.
  c.accounts.clear();
  for (let i = 0; i < GONE_AFTER_MISSES; i++) await make().tick(P);
  const snap = await engine.providerLedger(P);
  assert.equal(snap.channel!.status, "closed");
  assert.equal((await engine.providerTopUpPlan(P)).openDepositMicro, "0", "nothing is owed again");
  assert.equal(c.sent, 1);
  // New work is paid as usual: only the new amount.
  await engine.creditProvider(P, 50n, "r2");
  const reopened = (await make().tick(P)).find((e) => e.kind === "opened");
  assert.equal(reopened!.detail.voucher, "50");
});

test("a channel opened after the work it pays for hands that voucher to the provider's nodes at once", async () => {
  const { rpc } = chain();
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
  const treasury = keySigner(new Uint8Array(32).fill(6));
  const delivered: { provider: string; cumulative: string }[] = [];
  const mint = encodeBase58(new Uint8Array(32).fill(8));
  const op = new Leg2Operator(engine, { rpc, treasury, feePayer: treasury, routerSigner: encodeBase58(new Uint8Array(32).fill(7)), mint, treasuryOwner: treasury.publicKey, store: new MemoryStorage(), deliver: async (provider, v) => void delivered.push({ provider, cumulative: v.cumulative }) });
  await engine.creditProvider(P, 1234n, "r1");
  const opened = (await op.tick(P)).find((e) => e.kind === "opened")!;
  assert.equal(opened.detail.voucher, "1234");
  assert.deepEqual(delivered, [{ provider: P, cumulative: "1234" }]);
});

test("a provider's payout mint: its next channel opens in it, and a mint the treasury does not pay in falls back", async () => {
  const circle = encodeBase58(new Uint8Array(32).fill(11));
  const primary = encodeBase58(new Uint8Array(32).fill(8));
  const run = async (chosen: string | null) => {
    const { rpc } = chain();
    const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
    const treasury = keySigner(new Uint8Array(32).fill(6));
    const op = new Leg2Operator(engine, { rpc, treasury, feePayer: treasury, routerSigner: encodeBase58(new Uint8Array(32).fill(7)), mint: primary, mints: [primary, circle], payoutMint: async () => chosen, treasuryOwner: treasury.publicKey, store: new MemoryStorage() });
    await engine.creditProvider(P, 1000n, "r1");
    const opened = (await op.tick(P)).find((e) => e.kind === "opened")!;
    return { opened: opened.detail.mint, ledger: (await engine.providerLedger(P)).channel!.mint };
  };
  assert.deepEqual(await run(circle), { opened: circle, ledger: circle });
  assert.deepEqual(await run(null), { opened: primary, ledger: primary });
  assert.deepEqual(await run(encodeBase58(new Uint8Array(32).fill(12))), { opened: primary, ledger: primary });
});

test("a hold says what the credits have left with it counted, so the answer can carry the caller's budget", async () => {
  const core = new ChannelSessionCore(new MemoryStorage());
  await core.ensure("a");
  await core.grantStarter("1000");
  const first = await core.hold("1", "300");
  assert.ok(first.ok);
  assert.equal(first.fundsLeftMicro, "700");
  const second = await core.hold("2", "200");
  assert.ok(second.ok);
  assert.equal(second.fundsLeftMicro, "500", "live holds count");
  const replay = await core.hold("2", "200");
  assert.ok(replay.ok);
  assert.equal(replay.fundsLeftMicro, undefined, "a replayed hold does not restate it");
});
