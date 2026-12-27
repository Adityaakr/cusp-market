/** The x402 offers that charge actual cost (`upto`, and batch-settlement with server vouchers), top-ups and refunds. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeBase58, encodeBase58 } from "@cusp/sdk/base58";
import { ed25519 } from "@noble/curves/ed25519";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { leg1Splits } from "../../src/payments/admission";
import { openIx, topUpIx } from "../../src/payments/channels";
import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { FrontDoor, X402_OFFERS, x402Offers, type Serve, type X402Offer } from "../../src/payments/front-door";
import { OpsCore } from "../../src/payments/ops-core";
import { Settler } from "../../src/payments/settler";
import { computeUnitLimitIx, keySigner, type Instruction } from "../../src/payments/solana";
import { MemoryStorage } from "../../src/payments/storage";
import { voucherPayload } from "../../src/payments/voucher";
import { decodeTopUpTx } from "../../src/payments/wire";
import { encodeHeader, receiverBindingMemo } from "../../src/payments/x402";
import { authorizationPayload } from "../../src/payments/x402-metered";
import { FakeChain } from "./fake-chain";

const kp = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const payer = kp(41);
const P = payer.publicKey.toBase58();
const lifecycle = kp(42);
const L = lifecycle.publicKey.toBase58();
const operatorSeed = new Uint8Array(32).fill(43);
const O = kp(43).publicKey.toBase58();
const vault = kp(44).publicKey.toBase58();
const mint = kp(45).publicKey.toBase58();
const circle = kp(60).publicKey.toBase58();
const blockhash = kp(46).publicKey.toBase58();
const URL_ = "https://cusp.test/v1/chat/completions";
const CEILING = 100_000n;
const sign = (k: Keypair, m: Uint8Array) => encodeBase58(ed25519.sign(m, k.secretKey.slice(0, 32)));
const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const memo = (s: string): Instruction => ({ programId: MEMO_PROGRAM, keys: [], data: new TextEncoder().encode(s) });
const toWeb3 = (ix: Instruction) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })), data: Buffer.from(ix.data) });
const tx64 = (ixs: Instruction[], by = payer) => {
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: lifecycle.publicKey, recentBlockhash: blockhash, instructions: ixs.map(toWeb3) }).compileToV0Message());
  tx.sign([by]);
  return Buffer.from(tx.serialize()).toString("base64");
};
const costs = (micro: bigint): Serve => async ({ requestId }) => ({ status: 200, json: { ok: true }, actualMicro: micro, receipt: { receipt: { requestId } } as never });
const fails: Serve = async () => ({ status: 503, json: { error: {} }, actualMicro: 0n, receipt: null });

type Accept = { scheme: X402Offer; amount: string; asset: string; extra: Record<string, unknown> };

function setup(opts: { offers?: X402Offer[]; cap?: bigint; extraMints?: string[] } = {}) {
  const chain = new FakeChain(blockhash, vault);
  const clock = { ms: Date.now() };
  const life = keySigner(lifecycle.secretKey.slice(0, 32));
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ session: { operatorKey: { seed: operatorSeed }, now: () => clock.ms }, ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
  const store = new MemoryStorage();
  const settler = new Settler(store, { rpc: chain.rpc, payee: life, feePayer: life, treasuryOwner: L, now: () => clock.ms });
  const ops = new OpsCore(new MemoryStorage(), { leg2: null, leg1: { settler, source: engine.voucherSource() }, now: () => clock.ms });
  const door = new FrontDoor({ engine, rpc: chain.rpc, lifecycle: life, operator: O, vault, mint, mppNetwork: "localnet", x402Network: "solana:localnet", pricePerTokenMicro: 1n, suggestedDepositMicro: 1_000_000n, minimumDepositMicro: 100_000n, maxDepositMicro: opts.cap ?? 5_000_000n, challengeSecret: new Uint8Array(32).fill(7), realm: "cusp.test", treasuryOwner: L, x402Schemes: opts.offers ?? [...X402_OFFERS], ops, now: () => clock.ms, ...(opts.extraMints ? { extraMints: opts.extraMints } : {}) });
  const send = (payment: unknown, serve: Serve, ceiling = CEILING) => door.handle(new Request(URL_, { method: "POST", ...(payment ? { headers: { "payment-signature": encodeHeader(payment) } } : {}) }), ceiling, serve);
  const get = (payment?: unknown) => door.handleGet(new Request(URL_, payment ? { headers: { "payment-signature": encodeHeader(payment) } } : {}));
  const offer = async (o: X402Offer, ceiling = CEILING): Promise<Accept> => {
    const { accepts } = (await (await send(null, fails, ceiling)).json()) as { accepts: Accept[] };
    const [scheme, mode] = o.split(":");
    return accepts.find((a) => a.scheme === scheme && (a.extra.voucherSigner ?? "client") === (mode ?? "client"))!;
  };
  return { chain, clock, engine, door, settler, ops, send, get, offer };
}
type S = ReturnType<typeof setup>;
const settled = (r: Response) => JSON.parse(Buffer.from(r.headers.get("payment-response")!, "base64").toString()) as { success: boolean; transaction: string; amount: string; errorReason?: string; extra: { chargedAmount: string; commitmentId: string; channelState: Record<string, string>; voucher?: { maxClaimableAmount: string; signature: string; channelId: string; expiresAt: number }; paidFrom?: string; creditMicro?: string } };
const refusal = async (r: Response) => {
  assert.equal(r.status, 402, await r.clone().text());
  assert.equal(r.headers.get("payment-response"), null, "a refusal has no settlement, or clients skip the terms next to it");
  return (await r.json()) as { error: string; accepts: Accept[] };
};

/** A batch-settlement channel, in either voucher mode. */
async function session(s: S, server: boolean, o: { deposit?: bigint; salt?: bigint; memos?: string[] } = {}) {
  const deposit = o.deposit ?? 1_000_000n;
  const salt = o.salt ?? 77n;
  const accepted = await s.offer(server ? "batch-settlement:server" : "batch-settlement");
  const authorizer = server ? O : P;
  const { ix, channel } = openIx({ payer: P, rentPayer: L, payee: L, mint, authorizedSigner: authorizer, salt, openSlot: 4990n, deposit, gracePeriod: 3600, splits: leg1Splits(vault) });
  const channelConfig = { payer: P, payerAuthorizer: authorizer, receiver: vault, receiverAuthorizer: O, token: mint, withdrawDelay: 3600, salt: salt.toString(), openSlot: 4990, ...(server ? { voucherSigner: "server" } : {}) };
  let n = 0;
  const auth = (a: { requestId?: string; amount?: bigint; expiresAt?: number; by?: Keypair } = {}) => {
    const f = { channelId: channel, payer: P, operator: O, requestId: a.requestId ?? `r-${n++}`, authorizedAmount: a.amount ?? CEILING, expiresAt: a.expiresAt ?? Math.floor(s.clock.ms / 1000) + 120 };
    return { type: "proof", channelId: channel, payer: P, requestId: f.requestId, authorizedAmount: f.authorizedAmount.toString(), expiresAt: f.expiresAt, signature: sign(a.by ?? payer, authorizationPayload(f)) };
  };
  const voucher = (cumulative: bigint) => ({ channelId: channel, maxClaimableAmount: cumulative.toString(), expiresAt: 0, signature: sign(payer, voucherPayload(channel, cumulative, 0n)) });
  const pay = (payload: Record<string, unknown>) => ({ x402Version: 2, accepted, payload: { channelConfig, ...payload } });
  const memos = o.memos ?? [receiverBindingMemo(O), "ab".repeat(16)];
  const opening = { amount: deposit.toString(), transaction: tx64([computeUnitLimitIx(200_000), ix, ...memos.map(memo)]) };
  const topUp = (amount: bigint, nonce = "cd".repeat(16)) => ({ amount: amount.toString(), transaction: tx64([computeUnitLimitIx(60_000), topUpIx(channel, P, mint, amount), memo(nonce)]) });
  const open = (serve: Serve) => s.send(pay({ type: "deposit", deposit: opening, ...(server ? { authorization: auth() } : { voucher: voucher(CEILING) }) }), serve);
  return { channel, accepted, channelConfig, auth, voucher, pay, opening, topUp, open };
}

test("the 402 keeps the offers it had first, names the flow of each, and fits in a header with two mints", async () => {
  const s = setup({ extraMints: [circle] });
  const r = await s.send(null, fails);
  const { accepts } = (await r.clone().json()) as { accepts: Accept[] };
  const names = accepts.map((a) => `${a.scheme}${a.extra.voucherSigner ? ":server" : ""}`);
  assert.deepEqual(names, [...X402_OFFERS, ...X402_OFFERS]);
  assert.equal(accepts[1]!.extra.paymentFlow, "upfront");
  assert.equal(accepts[2]!.extra.paymentFlow, "escrow");
  assert.equal(accepts[0]!.extra.paymentFlow, undefined);
  const required = r.headers.get("payment-required")!.length;
  assert.ok(required <= 8190, `PAYMENT-REQUIRED is ${required} bytes; x402 clients take 8190`);
  let total = 0;
  r.headers.forEach((v, k) => (total += k.length + v.length + 4));
  assert.ok(total < 14_000, `the 402's headers are ${total} bytes; common clients stop at 16384`);
});

test("the gateway makes every offer unless told which, and never signs for more than its cap", async () => {
  assert.deepEqual(x402Offers({}), [...X402_OFFERS]);
  assert.deepEqual(x402Offers({ X402_OFFERS: "exact, batch-settlement" }), ["batch-settlement", "exact"]);
  const s = setup({ cap: 50_000n });
  assert.equal(await s.offer("upto"), undefined, "a ceiling above the cap cannot be escrowed under CUSP's key");
  assert.equal(await s.offer("batch-settlement:server"), undefined);
  assert.ok(await s.offer("exact"));
  assert.equal((await s.offer("batch-settlement:server", 10_000n)).extra.minDeposit, "50000", "the suggested deposit is one CUSP accepts");
});

test("a metered session: one deposit, then signed requests charged what they cost, then the rest back", async () => {
  const s = setup();
  const c = await session(s, true);
  const first = await c.open(costs(30_000n));
  assert.equal(first.status, 200, await first.clone().text());
  const open = settled(first);
  assert.equal(open.success, true);
  assert.equal(open.amount, "1000000");
  assert.ok(open.transaction);
  assert.equal(open.extra.chargedAmount, "30000", "the cost, not the ceiling");

  let at = 30_000n;
  for (const cost of [7n, 99_999n, 100_000n]) {
    const r = await s.send(c.pay({ type: "authorization", authorization: c.auth() }), costs(cost));
    assert.equal(r.status, 200, await r.clone().text());
    at += cost;
    const x = settled(r);
    assert.equal(x.transaction, "", "no transaction per request");
    assert.ok(x.extra.commitmentId);
    assert.equal(x.extra.chargedAmount, cost.toString());
    assert.equal(x.extra.voucher!.maxClaimableAmount, at.toString());
    assert.ok(ed25519.verify(decodeBase58(x.extra.voucher!.signature), voucherPayload(c.channel, at, 0n), kp(43).publicKey.toBytes()), "the operator's voucher verifies");
  }
  assert.deepEqual(s.chain.sent, ["open"]);

  const refund = c.pay({ type: "refund", authorization: c.auth({ amount: 0n }) });
  const done = await s.get(refund);
  assert.equal(done.status, 200, await done.clone().text());
  assert.equal(settled(done).amount, (1_000_000n - at).toString());
  assert.equal(s.chain.balances.get(P), -at, "the payer is out exactly what it was charged");
  assert.equal(s.chain.balances.get(vault), at);
  assert.match((await refusal(await s.send(c.pay({ type: "authorization", authorization: c.auth() }), costs(1n)))).error, /channel_closing/);
});

test("an authorization serves once, for this channel, from this payer, in its time", async () => {
  const s = setup();
  const c = await session(s, true);
  await c.open(costs(1_000n));
  const now = Math.floor(s.clock.ms / 1000);
  let served = 0;
  const count: Serve = async (x) => (served++, costs(10n)(x));
  const use = (authorization: unknown, more: Record<string, unknown> = {}) => s.send(c.pay({ type: "authorization", authorization, ...more }), count);
  const once = c.auth({ requestId: "same" });
  assert.equal((await use(once)).status, 200);
  assert.match((await refusal(await use(once))).error, /^duplicate_settlement/);
  s.clock.ms += 119_000;
  assert.match((await refusal(await use(once))).error, /^duplicate_settlement/, "still remembered just before it expires");
  s.clock.ms -= 119_000;
  assert.match((await refusal(await use(c.auth({ by: kp(50) })))).error, /voucher_signature/);
  assert.match((await refusal(await use(c.auth({ expiresAt: now - 1 })))).error, /expired/);
  assert.match((await refusal(await use(c.auth({ expiresAt: now + 4000 })))).error, /within 300 seconds/);
  assert.match((await refusal(await use(c.auth({ amount: 5n })))).error, /authorization is for 5/);
  assert.match((await refusal(await use({ ...c.auth(), channelId: P }))).error, /channel_id_mismatch/);
  assert.match((await refusal(await use(undefined))).error, /payload_type/);
  assert.match((await refusal(await use(c.auth(), { voucher: c.voucher(1n) }))).error, /payload_type/);
  assert.equal(served, 1);
  assert.equal((await s.engine.known({ id: c.channel, session: { channel: c.channel, voucher: null } }))!.spentMicro, "1010");
});

test("requests on one metered session can run side by side, and a failed one costs nothing", async () => {
  const s = setup();
  const c = await session(s, true);
  await c.open(costs(1n));
  const rs = await Promise.all([10n, 20n, 30n].map((n) => s.send(c.pay({ type: "authorization", authorization: c.auth() }), costs(n))));
  const claims = rs.map((r) => BigInt(settled(r).extra.voucher!.maxClaimableAmount)).sort((a, b) => Number(a - b));
  assert.equal(claims.at(-1), 61n);
  assert.equal(new Set(claims).size, 3, "each response has its own request's voucher");
  const bad = await s.send(c.pay({ type: "authorization", authorization: c.auth() }), fails);
  assert.equal(bad.status, 503);
  assert.equal(settled(bad).extra.chargedAmount, "0");
  assert.equal(settled(bad).success, false);
});

test("a top-up adds escrow and pays for a request, in both voucher modes, within CUSP's cap", async () => {
  for (const server of [true, false]) {
    const s = setup();
    const c = await session(s, server, { deposit: 150_000n });
    assert.equal((await c.open(costs(90_000n))).status, 200);
    // Client mode charges the ceiling it was quoted; server mode the cost.
    const spent = server ? 90_000n : CEILING;
    const steady = (n: bigint) => (server ? { type: "authorization", authorization: c.auth() } : { type: "voucher", voucher: c.voucher(n) });
    assert.match((await refusal(await s.send(c.pay(steady(spent + CEILING)), costs(1n)))).error, /cumulative_exceeds_deposit/);
    const more = (amount: bigint, nonce?: string) => c.pay({ ...steady(spent + CEILING), type: "deposit", deposit: c.topUp(amount, nonce) });
    assert.match((await refusal(await s.send(more(10n), costs(1n)))).error, /cumulative_exceeds_deposit/);
    if (server) assert.match((await refusal(await s.send(more(4_900_000n), costs(1n)))).error, /above the 5000000/);
    assert.deepEqual(s.chain.sent, ["open"], "a refused top-up moves nothing");
    const good = more(500_000n, "ef".repeat(16));
    const r = await s.send(good, costs(5_000n));
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(settled(r).amount, "500000");
    assert.equal(settled(r).extra.channelState.balance, "650000");
    await refusal(await s.send(good, costs(1n)));
    assert.deepEqual(s.chain.sent, ["open", "topUp"], "a replayed top-up is not sent again");
  }
});

test("a top-up CUSP must not sign is refused", () => {
  const ch = kp(70).publicKey.toBase58();
  const code = (ixs: Instruction[]) => {
    try {
      decodeTopUpTx(tx64(ixs), { feePayer: L });
      return "accepted";
    } catch (e) {
      return (e as { code: string }).code;
    }
  };
  const good = topUpIx(ch, P, mint, 5n);
  assert.equal(code([good, memo("x")]), "accepted");
  assert.equal(code([memo("x"), good]), "missing_top_up");
  assert.equal(code([good, good]), "unexpected_instruction");
  assert.equal(code([{ ...good, data: Uint8Array.of(...good.data, 0) }]), "malformed_top_up");
  assert.equal(code([{ ...good, keys: good.keys.map((k, i) => (i === 3 ? { ...k, pubkey: kp(71).publicKey.toBase58() } : k)) }]), "malformed_top_up");
  assert.equal(code([good, { ...memo("x"), keys: [{ pubkey: L, isSigner: true, isWritable: false }] }]), "fee_payer_misuse");
});

test("a client whose count is off is told where its channel stands, with the voucher that proves it", async () => {
  const s = setup();
  const c = await session(s, false);
  await c.open(costs(1n));
  const r = await refusal(await s.send(c.pay({ type: "voucher", voucher: c.voucher(CEILING * 3n) }), costs(1n)));
  assert.equal(r.error, "invalid_batch_settlement_svm_cumulative_amount_mismatch", "the bare code: clients compare the whole string");
  const [mine, other] = [r.accepts.find((a) => a.scheme === "batch-settlement" && !a.extra.voucherSigner)!, r.accepts.find((a) => a.extra.voucherSigner)!];
  assert.deepEqual(mine.extra.channelState, { channelId: c.channel, balance: "1000000", totalClaimed: "0", withdrawRequestedAt: 0, chargedCumulativeAmount: "100000" });
  assert.deepEqual(mine.extra.voucherState, { signedMaxClaimable: "100000", expiresAt: 0, signature: c.voucher(CEILING).signature });
  assert.equal(other.extra.channelState, undefined);
});

test("a session whose deposit landed unseen is taken on, not lost", async () => {
  const s = setup();
  const c = await session(s, true);
  s.chain.lostAnswer = true;
  assert.match((await refusal(await c.open(costs(1n)))).error, /setup_transaction/);
  s.chain.lostAnswer = false;
  assert.equal(s.chain.balances.get(P), -1_000_000n);
  const r = await s.send(c.pay({ type: "authorization", authorization: c.auth() }), costs(40n));
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(settled(r).extra.voucher!.maxClaimableAmount, "40");
  assert.equal((await s.get(c.pay({ type: "refund", authorization: c.auth({ amount: 0n }) }))).status, 200);
  assert.equal(s.chain.balances.get(P), -40n);
});

test("a server-voucher open is bound to CUSP's key; a client-voucher open may leave the memo out but not name another", async () => {
  const other = receiverBindingMemo(P);
  for (const [server, memos, ok] of [[true, ["x"], false], [true, [other], false], [false, ["x"], true], [false, [other], false]] as const) {
    const s = setup();
    const r = await (await session(s, server, { memos: [...memos] })).open(costs(1n));
    if (ok) assert.equal(r.status, 200);
    else assert.match((await refusal(r)).error, /receiver_authorizer_mismatch/);
    assert.equal(s.chain.sent.length, ok ? 1 : 0);
  }
});

test("a GET lists the terms and closes channels, and serves nothing", async () => {
  const s = setup();
  const c = await session(s, true);
  await c.open(costs(1n));
  assert.equal((await s.get()).status, 402);
  assert.match((await refusal(await s.get(c.pay({ type: "authorization", authorization: c.auth() })))).error, /only a batch-settlement refund/);
  assert.match((await refusal(await s.get(c.pay({ type: "refund" })))).error, /payload_type/);
  assert.deepEqual(s.chain.sent, ["open"]);
});

async function upto(s: S, o: { deposit?: bigint; over?: Record<string, unknown>; salt?: bigint } = {}) {
  const accepted = await s.offer("upto");
  const salt = o.salt ?? 5n;
  const { ix, channel } = openIx({ payer: P, rentPayer: L, payee: L, mint, authorizedSigner: O, salt, openSlot: 4990n, deposit: o.deposit ?? CEILING, gracePeriod: 3600, splits: leg1Splits(vault) });
  const payload = { from: P, maxAmount: accepted.amount, expiresAt: Math.floor(s.clock.ms / 1000) + 300, validAfter: 0, nonce: salt.toString(), openSlot: "4990", channelId: channel, deposit: accepted.amount, authorizedSigner: O, openTransaction: tx64([computeUnitLimitIx(200_000), ix, memo("ab".repeat(16))]), ...o.over };
  return { channel, payment: { x402Version: 2, accepted, payload } };
}

test("upto: one request, charged its cost, and the rest of the ceiling back before the answer", async () => {
  const s = setup();
  const u = await upto(s);
  const r = await s.send(u.payment, costs(12_345n));
  assert.equal(r.status, 200, await r.clone().text());
  const x = settled(r);
  assert.equal(x.success, true);
  assert.equal(x.amount, "12345");
  assert.ok(x.transaction);
  assert.equal(s.chain.balances.get(P), -12_345n);
  assert.equal(s.chain.balances.get(vault), 12_345n);
  await refusal(await s.send(u.payment, costs(1n)));
  // The account's rent comes back once the program allows it.
  await s.settler.tick(s.engine.voucherSource());
  assert.equal(s.chain.accounts.size, 1);
  s.chain.slot = 4990 + 1501;
  const evs = await s.settler.tick(s.engine.voucherSource());
  assert.deepEqual(evs.map((e) => e.kind), ["reclaimed"]);
  assert.equal(s.chain.accounts.size, 0);
  assert.equal((await s.settler.tracked()).length, 0, "nothing is kept of a finished one-request channel");
});

test("upto: a request that is not served is refunded in full", async () => {
  const s = setup();
  const r = await s.send((await upto(s)).payment, fails);
  assert.equal(r.status, 503);
  assert.equal(settled(r).amount, "0");
  assert.equal(s.chain.balances.get(P), 0n);
});

test("upto: if the close does not land the answer still goes out, and the settler finishes it", async () => {
  const s = setup();
  s.chain.failing.add("settleAndSeal");
  const r = await s.send((await upto(s)).payment, costs(500n));
  assert.equal(r.status, 200);
  assert.deepEqual([settled(r).success, settled(r).errorReason, settled(r).amount], [false, "settlement_pending", "500"]);
  s.chain.failing.clear();
  await s.settler.tick(s.engine.voucherSource());
  assert.equal(s.chain.balances.get(P), -CEILING, "not yet: it may still be closing");
  s.clock.ms += 121_000;
  await s.settler.tick(s.engine.voucherSource());
  assert.equal(s.chain.balances.get(P), -500n);
  assert.equal(s.chain.balances.get(vault), 500n);
});

test("upto: a deposit that landed unseen goes back to the payer", async () => {
  const s = setup();
  s.chain.lostAnswer = true;
  await refusal(await s.send((await upto(s)).payment, costs(500n)));
  s.chain.lostAnswer = false;
  assert.equal(s.chain.balances.get(P), -CEILING);
  s.clock.ms += 121_000;
  await s.settler.tick(s.engine.voucherSource());
  assert.equal(s.chain.balances.get(P), 0n);
});

test("upto refuses what does not match its terms before anything is sent", async () => {
  const cases: [RegExp, Parameters<typeof upto>[1]][] = [
    [/deposit is not the ceiling/, { deposit: CEILING - 1n }],
    [/must be exactly/, { over: { deposit: "5" } }],
    [/authorizer_address_mismatch/, { over: { authorizedSigner: P } }],
    [/unexpected_voucher/, { over: { voucherSignature: "x" } }],
    [/svm_payload_type/, { over: { type: "deposit" } }],
    [/not valid now/, { over: { expiresAt: 5 } }],
    [/lifetime_exceeded/, { over: { expiresAt: Math.floor(Date.now() / 1000) + 9000 } }],
    [/nonce, openSlot or grace/, { over: { nonce: "6" } }],
    [/channelId/, { over: { channelId: P } }],
    [/payer is not/, { over: { from: kp(50).publicKey.toBase58() } }],
    [/incomplete/, { over: { openTransaction: undefined } }],
  ];
  const s = setup();
  for (const [why, o] of cases) assert.match((await refusal(await s.send((await upto(s, o)).payment, costs(1n)))).error, why);
  assert.equal(s.chain.sent.length, 0);
});

test("a flat voucher is collected even after a higher one whose request failed", async () => {
  const s = setup();
  const c = await session(s, false);
  await c.open(costs(1n));
  // A dearer request fails: its voucher is held, but it paid for nothing.
  const dear = { ...c.accepted, amount: "400000" };
  await s.send({ ...c.pay({ type: "voucher", voucher: c.voucher(500_000n) }), accepted: dear }, fails, 400_000n);
  const r = await s.send(c.pay({ type: "voucher", voucher: c.voucher(200_000n) }), costs(1n));
  assert.equal(r.status, 200, await r.clone().text());
  const best = await s.engine.bestVoucher({ id: c.channel, session: { channel: c.channel, voucher: null } });
  assert.equal(best!.cumulative, "200000", "CUSP can claim both requests it served");
});
