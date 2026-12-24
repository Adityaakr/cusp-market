import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";
import { publicKeyOf, type Ed25519Seed, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { MICRO_PER_USDC } from "../../src/payments/money";
import { ChannelSessionCore } from "../../src/payments/channel-session";
import { MemoryStorage } from "../../src/payments/storage";
import { PaymentError, type AccountRef, type Capture, type Hold, type HoldResult } from "../../src/payments/types";
import { checkChannelVoucher, signChannelVoucher } from "../../src/payments/voucher";

const USDC = MICRO_PER_USDC;
const seed = (n: number): Ed25519Seed => ({ seed: new Uint8Array(32).fill(n) });
const addr = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const operatorKey = seed(1);
const routerKey = seed(2);
const operator = publicKeyOf(operatorKey);

const receipt = (requestId: string) => ({ receipt: { requestId }, signature: "" }) as unknown as SignedReceiptV1;

function setup(opts: { now?: () => number } = {}) {
  const backends = memoryBackends({ session: { operatorKey, now: opts.now }, ledger: { routerKey, now: opts.now } });
  return { engine: new CuspPaymentEngine({ backends }), backends };
}

const alice: AccountRef = { id: addr(10) };

async function held(engine: CuspPaymentEngine, who: AccountRef, rid: string, amount: bigint): Promise<Hold> {
  const r = await engine.hold(who, rid, amount);
  assert.ok(r.ok, `hold ${rid} refused: ${!r.ok ? r.reason : ""}`);
  return r.hold;
}

function refused(r: HoldResult): Extract<HoldResult, { ok: false }> {
  assert.equal(r.ok, false);
  return r as Extract<HoldResult, { ok: false }>;
}

async function withStarter(engine: CuspPaymentEngine, who = alice) {
  await engine.grantStarter(who, 2n * USDC);
}

test("the starter grant of 2 USDC is given once", async () => {
  const { engine } = setup();
  await withStarter(engine);
  await withStarter(engine);
  const v = await engine.view(alice);
  assert.equal(v.creditsMicro, "2000000");
  assert.equal(v.starterGranted, true);
  const h = await held(engine, alice, "r1", 500_000n);
  await engine.capture(h, 400_000n, receipt("r1"));
  assert.equal((await engine.view(alice)).creditsMicro, "1600000");
  assert.equal((await engine.view(alice)).spentMicro, "400000");
});

test("concurrent holds never overspend the credits", async () => {
  const { engine } = setup();
  await withStarter(engine);
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => engine.hold(alice, `c${i}`, 100_000n)));
  assert.equal(results.filter((r) => r.ok).length, 20, "exactly 2 USDC / 0.1 USDC holds succeed");
  for (const r of results) if (!r.ok) assert.equal(r.code, "payment_required");
  const v = await engine.view(alice);
  assert.equal(v.creditsMicro, "0");
  assert.equal(v.heldMicro, "2000000");
});

test("an overspend is refused with the amounts and a reason", async () => {
  const { engine } = setup();
  await withStarter(engine);
  const r = refused(await engine.hold(alice, "big", 3n * USDC));
  assert.equal(r.code, "payment_required");
  assert.equal(r.availableMicro, "2000000");
  assert.equal(r.neededMicro, "3000000");
  assert.match(r.reason!, /up to 3\.000000 test USDC and 2\.000000 is available/);
  assert.equal((await engine.quote(alice, 3n * USDC)).ok, false);
  assert.equal((await engine.quote(alice, USDC)).mode, "credits");
});

test("an account with no credits and no channel is refused", async () => {
  const { engine } = setup();
  assert.equal(refused(await engine.hold(alice, "x", 1n)).code, "payment_required");
});

test("release returns the hold and bills nothing", async () => {
  const { engine } = setup();
  await withStarter(engine);
  const h = await held(engine, alice, "r", 2n * USDC);
  refused(await engine.hold(alice, "r2", 1n));
  await engine.release(h);
  assert.equal((await engine.view(alice)).creditsMicro, "2000000");
  await held(engine, alice, "r2", 1n);
});

test("hold and capture are idempotent by requestId; a replayed capture is a no-op", async () => {
  const { engine } = setup();
  await withStarter(engine);
  const h1 = await held(engine, alice, "r", 300_000n);
  const h2 = await held(engine, alice, "r", 999_999n);
  assert.deepEqual(h2, h1, "a second hold returns the first");
  const c1 = await engine.capture(h1, 120_000n, receipt("r"));
  const c2 = await engine.capture(h1, 250_000n, receipt("r"));
  assert.equal(c1.replay, false);
  assert.equal(c2.replay, true);
  assert.equal(c2.billedMicro, "120000", "the replay returns the first capture");
  assert.equal((await engine.view(alice)).creditsMicro, (2n * USDC - 120_000n).toString());
  await engine.release(h1);
  assert.equal((await engine.view(alice)).creditsMicro, (2n * USDC - 120_000n).toString(), "release after capture changes nothing");
  assert.equal(refused(await engine.hold(alice, "r", 1n)).code, "request_done");
});

test("capture bills at most the hold and flags it", async () => {
  const { engine } = setup();
  await withStarter(engine);
  const h = await held(engine, alice, "r", 100_000n);
  const c = await engine.capture(h, 150_000n, receipt("r"));
  assert.equal(c.billedMicro, "100000");
  assert.equal(c.capped, true);
});

test("capture after release, or with another request's receipt, is refused", async () => {
  const { engine } = setup();
  await withStarter(engine);
  const h = await held(engine, alice, "r", 100_000n);
  await assert.rejects(engine.capture(h, 1n, receipt("other")), (e: unknown) => e instanceof PaymentError && e.code === "receipt_mismatch");
  await engine.release(h);
  await assert.rejects(engine.capture(h, 1n, receipt("r")), (e: unknown) => e instanceof PaymentError && e.code === "unknown_hold");
});

test("a hold that is never captured stops counting after its TTL", async () => {
  let now = 1_000_000;
  const storage = new MemoryStorage();
  const core = new ChannelSessionCore(storage, { now: () => now });
  await core.ensure("a");
  await core.grantStarter("2000000");
  assert.ok((await core.hold("r", "2000000")).ok);
  assert.equal((await core.hold("r2", "1")).ok, false);
  now += 16 * 60_000;
  // Its amount may already back another request, so a late capture bills nothing.
  assert.equal((await core.capture("r", "2000000")).ok, false);
  assert.ok((await core.hold("r2", "2000000")).ok);
  assert.equal((storage.dump() as Record<string, unknown>)["hold:r"], undefined, "swept by the next hold");
  assert.equal((await core.view()).spentMicro, "0");
  now += 16 * 60_000;
  assert.equal(await core.sweepExpiredHolds(), 1);
});

test("operator mode: credits first, then the channel; the operator key signs vouchers equal to what was served", async () => {
  const { engine } = setup();
  const channel = addr(20);
  await assert.rejects(engine.attachChannel(alice, { address: channel, kind: "operator", signer: operator, depositMicro: "6000000" }), /above the 5\.000000 test USDC cap/);
  await engine.attachChannel(alice, { address: channel, kind: "operator", signer: operator, depositMicro: "5000000" });
  assert.equal((await engine.quote(alice, USDC)).mode, "operator");
  let last = 0n;
  for (let i = 0; i < 10; i++) {
    const h = await held(engine, alice, `o${i}`, 400_000n);
    assert.equal(h.mode, "operator");
    assert.equal(h.channel, channel);
    const c = await engine.capture(h, 333_333n, receipt(`o${i}`));
    last += 333_333n;
    assert.equal(c.channel, channel);
    assert.equal(c.cumulativeMicro, last.toString());
    const check = checkChannelVoucher(c.voucher, { channel, signer: operator, deposit: 5n * USDC });
    assert.ok(check.ok && check.cumulative === last);
  }
  assert.equal(refused(await engine.hold(alice, "x", 2n * USDC)).code, "payment_required", "5 − 3.33 left cannot cover 2");
  assert.equal((await engine.bestVoucher(alice))?.cumulative, last.toString());
});

test("operator mode uses credits while they cover the hold", async () => {
  const { engine } = setup();
  await withStarter(engine);
  await engine.attachChannel(alice, { address: addr(23), kind: "operator", signer: operator, depositMicro: "5000000" });
  assert.equal((await held(engine, alice, "a", 1_500_000n)).mode, "credits");
  assert.equal((await held(engine, alice, "b", 1_000_000n)).mode, "operator", "0.5 credits left cannot cover 1.0");
});

test("operator mode under concurrent load never signs above the deposit", async () => {
  const { engine } = setup();
  const channel = addr(21);
  await engine.attachChannel(alice, { address: channel, kind: "operator", signer: operator, depositMicro: "1000000" });
  const caps = await Promise.all(
    Array.from({ length: 40 }, async (_, i): Promise<Capture | null> => {
      const r = await engine.hold(alice, `p${i}`, 50_000n);
      return r.ok ? engine.capture(r.hold, 50_000n, receipt(`p${i}`)) : null;
    }),
  );
  const done = caps.filter((c): c is Capture => c !== null);
  assert.equal(done.length, 20);
  const max = done.reduce((m, c) => (BigInt(c.cumulativeMicro!) > m ? BigInt(c.cumulativeMicro!) : m), 0n);
  assert.equal(max, USDC);
  assert.equal((await engine.view(alice)).channel?.voucherMicro, "1000000");
});

test("session mode: the gateway spends only what the buyer signed, and refuses forged or backwards vouchers", async () => {
  const buyerKey = seed(30);
  const buyer = publicKeyOf(buyerKey);
  const channel = addr(31);
  const backends = memoryBackends({ session: { operatorKey }, ledger: { routerKey } });
  const engine = new CuspPaymentEngine({
    backends,
    admitSessionChannel: async (c) => ({ address: c, kind: "session", signer: buyer, depositMicro: "3000000" }),
  });
  const ref = (v: ReturnType<typeof signChannelVoucher> | null): AccountRef => ({ id: buyer, session: { channel, voucher: v } });

  assert.equal(refused(await engine.hold(ref(null), "s0", 100_000n)).code, "payment_required", "no voucher, no headroom");
  const v1 = signChannelVoucher(buyerKey, channel, 500_000n);
  const h1 = await held(engine, ref(v1), "s1", 400_000n);
  assert.equal(h1.mode, "session");
  assert.equal(h1.session, `chan:${channel}`);
  const c1 = await engine.capture(h1, 250_000n, receipt("s1"));
  assert.equal(c1.cumulativeMicro, "250000");
  assert.equal(refused(await engine.hold(ref(v1), "s2", 400_000n)).code, "payment_required", "only 250k of signed headroom left");

  const forged = { ...signChannelVoucher(seed(99), channel, 2n * USDC), signer: buyer };
  assert.equal(refused(await engine.hold(ref(forged), "s2", 1n)).code, "invalid_voucher");
  assert.match(refused(await engine.hold(ref(signChannelVoucher(buyerKey, channel, 100_000n)), "s2", 1n)).reason!, /below what was already served/);
  assert.match(refused(await engine.hold(ref(signChannelVoucher(buyerKey, channel, 4n * USDC)), "s2", 1n)).reason!, /above the deposit/);
  const expiring = signChannelVoucher(buyerKey, channel, USDC, BigInt(Math.floor(Date.now() / 1000) + 600));
  assert.match(refused(await engine.hold(ref(expiring), "s2", 1n)).reason!, /must not expire/);
  const otherChannel = signChannelVoucher(buyerKey, addr(77), USDC);
  assert.equal(refused(await engine.hold(ref(otherChannel), "s2", 1n)).code, "invalid_voucher");

  const v2 = signChannelVoucher(buyerKey, channel, 850_000n);
  const h2 = await held(engine, ref(v2), "s2", 600_000n);
  const c2 = await engine.capture(h2, 600_000n, receipt("s2"));
  assert.equal(c2.cumulativeMicro, "850000");
  assert.equal((await engine.bestVoucher(ref(null)))?.cumulative, "850000", "the settler gets the buyer's highest voucher");
  assert.equal((await engine.view(ref(null))).starterGranted, false);
  await engine.grantStarter(ref(null), 2n * USDC);
  assert.equal((await engine.view(ref(null))).creditsMicro, "0", "session channels never get starter credits");
});

test("a session channel that admission refuses is never metered", async () => {
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey } }), admitSessionChannel: async () => ({ refused: "grace 1s is under 720s" }) });
  const r = refused(await engine.hold({ id: addr(1), session: { channel: addr(2), voucher: null } }, "x", 1n));
  assert.equal(r.code, "channel_refused");
  assert.match(r.reason!, /grace/);
  const noAdmit = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey } }) });
  assert.equal(refused(await noAdmit.hold({ id: addr(1), session: { channel: addr(2), voucher: null } }, "x", 1n)).code, "unknown_channel");
});

test("a closing channel takes no new requests", async () => {
  const { engine } = setup();
  const channel = addr(22);
  await engine.attachChannel(alice, { address: channel, kind: "operator", signer: operator, depositMicro: "1000000" });
  await engine.attachChannel(alice, { address: channel, kind: "operator", signer: operator, depositMicro: "1000000", status: "closing" });
  assert.equal(refused(await engine.hold(alice, "z", 1n)).code, "channel_closing");
  await assert.rejects(engine.attachChannel(alice, { address: channel, kind: "operator", signer: operator, depositMicro: "900000" }), /never goes down/);
});

// ---------------------------------------------------------------- leg 2

const provider = addr(40);

test("leg 2: a credit before the channel exists is owed, and the first voucher pays it", async () => {
  const { engine } = setup();
  assert.equal(await engine.creditProvider(provider, 70_000n, "q1"), null);
  const v = await engine.attachProviderChannel(provider, { address: addr(41), depositMicro: "10000000" });
  assert.equal(v?.cumulative, "70000");
  const v2 = await engine.creditProvider(provider, 30_000n, "q2");
  assert.equal(v2?.cumulative, "100000");
  assert.equal(v2?.t, "voucher");
  assert.ok(checkChannelVoucher(v2, { channel: addr(41), signer: publicKeyOf(routerKey) }).ok);
  assert.deepEqual(await engine.latestVoucher(provider), v2);
});

test("leg 2: credits are idempotent, and a withheld request is never paid", async () => {
  const { engine } = setup();
  await engine.attachProviderChannel(provider, { address: addr(42), depositMicro: "10000000" });
  await engine.creditProvider(provider, 50_000n, "a");
  const replay = await engine.creditProvider(provider, 50_000n, "a");
  assert.equal(replay?.cumulative, "50000");
  assert.equal(await engine.withholdProvider(provider, "bad", 80_000n, "response hash does not match"), true);
  assert.equal(await engine.creditProvider(provider, 80_000n, "bad"), null);
  assert.equal(await engine.withholdProvider(provider, "a", 50_000n, "late"), false, "an already-paid request cannot be withheld");
  const snap = await engine.providerLedger(provider);
  assert.equal(snap.owedMicro, "50000");
  assert.equal(snap.withheldMicro, "80000");
  assert.equal(snap.channel?.signedMicro, "50000");
});

test("leg 2: the router key never signs above the deposit, and the deposit never above the cap", async () => {
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey, maxDepositMicro: 2n * USDC, lowWaterMicro: 500_000n } }) });
  await assert.rejects(engine.attachProviderChannel(provider, { address: addr(43), depositMicro: "3000000" }), /above the 2\.000000 test USDC cap/);
  await engine.attachProviderChannel(provider, { address: addr(43), depositMicro: "1000000" });
  let lastCum = 0n;
  for (let i = 0; i < 15; i++) {
    const v = await engine.creditProvider(provider, 100_000n, `k${i}`);
    if (v) lastCum = BigInt(v.cumulative);
  }
  assert.equal(lastCum, USDC, "vouchers stop at the deposit");
  assert.equal((await engine.providerLedger(provider)).unvoucheredMicro, "500000", "the rest stays owed");
  assert.equal((await engine.providerTopUpPlan(provider)).topUpMicro, "1000000", "top up to the 2 USDC cap, not past it");
  const v = await engine.attachProviderChannel(provider, { address: addr(43), depositMicro: "2000000" });
  assert.equal(v?.cumulative, "1500000", "after the top-up the waiting credits are vouchered");
  assert.equal((await engine.providerLedger(provider)).unvoucheredMicro, "0");
});

test("leg 2: a closed channel's settled amount counts as paid; the next channel pays the rest", async () => {
  const { engine } = setup();
  await engine.attachProviderChannel(provider, { address: addr(44), depositMicro: "1000000" });
  await engine.creditProvider(provider, 600_000n, "m1");
  await engine.markProviderChannel(provider, "closing");
  assert.equal(await engine.creditProvider(provider, 100_000n, "m2"), null, "no vouchers on a closing channel");
  await assert.rejects(engine.attachProviderChannel(provider, { address: addr(45), depositMicro: "1000000" }), /close it first/);
  await engine.markProviderChannel(provider, "closed", 400_000n);
  assert.ok(BigInt((await engine.providerTopUpPlan(provider)).openDepositMicro) >= 300_000n);
  const v = await engine.attachProviderChannel(provider, { address: addr(45), depositMicro: "1000000" });
  assert.equal(v?.cumulative, "300000", "600k signed but only 400k settled, plus 100k new");
});
