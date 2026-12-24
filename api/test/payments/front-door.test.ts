/** The 402 front door against a fake chain: who may close a channel, when, and what a refusal says. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeBase58, encodeBase58 } from "@cusp/sdk/base58";
import { ed25519 } from "@noble/curves/ed25519";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { leg1Splits } from "../../src/payments/admission";
import { CHANNEL_ACCOUNT_LEN, decodeChannel, openIx, PAYMENT_CHANNELS_PROGRAM, splitsHash } from "../../src/payments/channels";
import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { FrontDoor, type Serve } from "../../src/payments/front-door";
import { makeChallenge } from "../../src/payments/mpp";
import { Settler } from "../../src/payments/settler";
import { keySigner, RpcError, type Instruction, type SolanaRpc } from "../../src/payments/solana";
import { MemoryStorage } from "../../src/payments/storage";
import { voucherPayload } from "../../src/payments/voucher";
import { b64url, jcs } from "../../src/payments/wire";
import { batchRequirements, encodeHeader } from "../../src/payments/x402";

const kp = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const payer = kp(41);
const P = payer.publicKey.toBase58();
const lifecycle = kp(42);
const operatorSeed = new Uint8Array(32).fill(43);
const operator = kp(43).publicKey.toBase58();
const vault = kp(44).publicKey.toBase58();
const mint = kp(45).publicKey.toBase58();
const blockhash = kp(46).publicKey.toBase58();
const secret = new Uint8Array(32).fill(7);
const URL_ = "https://cusp.test/v1/chat/completions";
const CEILING = 100_000n;
const toWeb3 = (ix: Instruction) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })), data: Buffer.from(ix.data) });
const sign = (k: Keypair, m: Uint8Array) => encodeBase58(ed25519.sign(m, k.secretKey.slice(0, 32)));

/** One channel's account as the program would write it. */
function account(signer: string, deposit: bigint, status = 0, closureStartedAt = 0n, m = mint): Uint8Array {
  const d = new Uint8Array(CHANNEL_ACCOUNT_LEN);
  const v = new DataView(d.buffer);
  d[0] = 1;
  d[3] = status;
  v.setBigUint64(4, 77n, true);
  v.setBigUint64(12, deposit, true);
  v.setBigInt64(36, closureStartedAt, true);
  v.setUint32(52, 3600, true);
  d.set(splitsHash(leg1Splits(vault)), 56);
  const keys: [string, number][] = [[P, 88], [lifecycle.publicKey.toBase58(), 120], [signer, 152], [m, 184], [lifecycle.publicKey.toBase58(), 216]];
  for (const [k, at] of keys) d.set(decodeBase58(k), at);
  v.setBigUint64(248, 4990n, true);
  return d;
}

function setup(extraMints?: string[]) {
  const chain = { accounts: new Map<string, Uint8Array>(), sent: 0, lookups: 0, fail: null as Error | null, onSend: (() => undefined) as () => void };
  const info = (a: string) => (chain.accounts.has(a) ? { owner: PAYMENT_CHANNELS_PROGRAM, data: chain.accounts.get(a)!, lamports: 1, executable: false } : null);
  const rpc = {
    getSlot: async () => (chain.lookups++, 5000),
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 1 }),
    getAccountInfo: async (a: string) => info(a),
    getMultipleAccounts: async (as: string[]) => as.map(info),
    sendTransaction: async () => {
      if (chain.fail) throw chain.fail;
      chain.sent++;
      chain.onSend();
      return "sig";
    },
    confirm: async () => undefined,
  } as unknown as SolanaRpc;
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ session: { operatorKey: { seed: operatorSeed } }, ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
  const life = keySigner(lifecycle.secretKey.slice(0, 32));
  const door = new FrontDoor({ engine, rpc, lifecycle: life, operator, vault, mint, mppNetwork: "localnet", x402Network: "solana:localnet", pricePerTokenMicro: 1n, suggestedDepositMicro: 1_000_000n, minimumDepositMicro: 100_000n, maxDepositMicro: 5_000_000n, challengeSecret: secret, realm: "cusp.test", treasuryOwner: lifecycle.publicKey.toBase58(), ...(extraMints ? { extraMints } : {}) });
  const settler = (now?: () => number) => new Settler(new MemoryStorage(), { rpc, payee: life, feePayer: life, treasuryOwner: lifecycle.publicKey.toBase58(), ...(now ? { now } : {}) });
  return { chain, engine, door, settler };
}

const serves = (micro: bigint): Serve => async ({ requestId }) => ({ status: 200, json: { ok: true }, actualMicro: micro, receipt: { receipt: { requestId } } as never });

function openTx(signer: string, deposit: bigint, m = mint) {
  const life = lifecycle.publicKey.toBase58();
  const { ix, channel } = openIx({ payer: P, rentPayer: life, payee: life, mint: m, authorizedSigner: signer, salt: 77n, openSlot: 4990n, deposit, gracePeriod: 3600, splits: leg1Splits(vault) });
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: lifecycle.publicKey, recentBlockhash: blockhash, instructions: [toWeb3(ix)] }).compileToV0Message());
  tx.sign([payer]);
  return { channel, transaction: Buffer.from(tx.serialize()).toString("base64") };
}

/** An MPP session: `open` pays for the first call, then `use` and `close`. */
function mpp(s: ReturnType<typeof setup>, deposit = 1_000_000n, m = mint) {
  const c = makeChallenge(secret, s.door.sessionTerms(m), { blockhash, slot: 5000 }, Date.now());
  const { channel, transaction } = openTx(operator, deposit, m);
  const authentication = { type: "proof", challengeId: c.id, payer: P, signature: sign(payer, new TextEncoder().encode(jcs({ channelId: channel, domain: "mpp-session-auth-v1", payer: P, sessionChallengeId: c.id }))) };
  const send = (payload: Record<string, unknown>, serve: Serve) => s.door.handle(new Request(URL_, { method: "POST", headers: { authorization: `Payment ${b64url(JSON.stringify({ challenge: c, payload }))}` } }), CEILING, serve);
  const life = lifecycle.publicKey.toBase58();
  s.chain.onSend = () => void s.chain.accounts.set(channel, account(operator, deposit, 0, 0n, m));
  return {
    channel,
    open: (serve: Serve) => send({ action: "open", channelId: channel, payer: P, payee: life, mint: m, authorizedSigner: operator, salt: "77", depositAmount: deposit.toString(), openSlot: "4990", gracePeriodSeconds: 3600, transaction, authentication }, serve),
    act: (action: string, serve: Serve = serves(1n)) => send({ action, channelId: channel, authentication }, serve),
  };
}

test("unpaid 402s share one blockhash and slot lookup, so a flood of them costs no RPC calls each", async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) assert.equal((await s.door.challenge(URL_, 1000n)).status, 402);
  assert.equal(s.chain.lookups, 1);
});

test("MPP: a session cannot be closed under requests still being served, so they are always paid for", async () => {
  const s = setup();
  const m = mpp(s);
  const first = await m.open(serves(30_000n));
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(first.headers.get("x-cusp-charged"), "30000");

  // Nine calls start, each holding its ceiling. The buyer asks to close before any is billed.
  let finish!: () => void;
  const gate = new Promise<void>((r) => (finish = r));
  const slow: Serve = async (ctx) => (await gate, serves(90_000n)(ctx));
  const calls = Array.from({ length: 9 }, () => m.act("use", slow));
  await new Promise((r) => setTimeout(r, 20));
  const sent = s.chain.sent;
  const early = await m.act("close");
  assert.equal(early.status, 409);
  assert.equal(s.chain.sent, sent, "nothing was sent to the chain");
  finish();
  for (const r of await Promise.all(calls)) assert.equal(r.headers.get("x-cusp-charged"), "90000");

  const closed = await m.act("close");
  assert.equal(closed.status, 200, await closed.clone().text());
  const best = await s.engine.bestVoucher({ id: m.channel, session: { channel: m.channel, voucher: null } });
  assert.equal(best!.cumulative, "840000", "the close carried a voucher for every call served");
  assert.equal((await m.act("use")).status, 402, "a closed session serves nothing");
});

test("MPP: after a close that failed on chain the session takes no calls, and the close can be retried", async () => {
  const s = setup();
  const m = mpp(s);
  await m.open(serves(30_000n));
  s.chain.fail = new Error("fetch failed: https://rpc.example/?api-key=SECRET");
  await assert.rejects(m.act("close"));
  assert.equal((await m.act("use")).status, 402);
  s.chain.fail = null;
  assert.equal((await m.act("close")).status, 200);
});

test("a refusal says what the chain said, never an internal error's text", async () => {
  for (const [err, want] of [[new Error("https://rpc.example/?api-key=SECRET"), /could not be sent/], [new RpcError("sendTransaction: insufficient funds"), /insufficient funds/]] as const) {
    const s = setup();
    s.chain.fail = err;
    const text = await (await mpp(s).open(serves(1n))).text();
    assert.match(text, want);
    assert.doesNotMatch(text, /SECRET/);
  }
  const s = setup();
  const r = await mpp(s).open(async () => {
    throw new Error("D1_ERROR: no such table secrets");
  });
  assert.equal(r.status, 502);
  assert.doesNotMatch(await r.text(), /D1_ERROR/);
});

test("x402 batch: only the payer's voucher refunds a channel; its public config is not enough", async () => {
  const s = setup();
  const { channel, transaction } = openTx(P, 1_000_000n);
  s.chain.onSend = () => void s.chain.accounts.set(channel, account(P, 1_000_000n));
  const accepted = batchRequirements(s.door.batchTerms(), CEILING);
  const channelConfig = { payer: P, payerAuthorizer: P, receiver: vault, receiverAuthorizer: operator, token: mint, withdrawDelay: 3600, salt: "77", openSlot: 4990 };
  const voucher = (n: bigint, k = payer) => ({ channelId: channel, maxClaimableAmount: n.toString(), expiresAt: 0, signature: sign(k, voucherPayload(channel, n, 0n)) });
  const pay = (payload: Record<string, unknown>) => s.door.handle(new Request(URL_, { method: "POST", headers: { "payment-signature": encodeHeader({ x402Version: 2, accepted, payload: { channelConfig, ...payload } }) } }), CEILING, serves(5n));
  const opened = await pay({ type: "deposit", voucher: voucher(CEILING), deposit: { amount: "1000000", transaction } });
  assert.equal(opened.status, 200, await opened.clone().text());

  const sent = s.chain.sent;
  for (const [name, v] of [["no voucher", undefined], ["another key", voucher(CEILING, kp(50))], ["another amount", voucher(CEILING + 1n)]] as const) {
    assert.equal((await pay({ type: "refund", ...(v ? { voucher: v } : {}) })).status, 402, name);
  }
  assert.equal(s.chain.sent, sent);
  const done = await pay({ type: "refund", voucher: voucher(CEILING) });
  assert.equal(done.status, 200, await done.clone().text());

  // A malformed config is refused, not a server error.
  assert.equal((await pay({ type: "voucher", channelConfig: { ...channelConfig, openSlot: 1.5 }, voucher: voucher(1n) })).status, 402);
});

test("settler: request_close waits for requests in flight, but never into the end of the grace", async () => {
  const s = setup();
  const started = 1_800_000_000;
  let now = (started + 30) * 1000;
  const settler = s.settler(() => now);
  const ch = openTx(operator, 1n).channel;
  let inFlight = 2;
  const statuses: string[] = [];
  const source = { best: async () => null, inFlight: async () => inFlight, update: async (_s: string, _c: string, i: { status: string }) => void statuses.push(i.status) };
  await settler.track(ch, `chan:${ch}`, leg1Splits(vault));
  const closing = Array.from({ length: 4 }, (_, i) => i).find((i) => (s.chain.accounts.set(ch, account(operator, 1n, i, BigInt(started))), decodeChannel(s.chain.accounts.get(ch)!).status === "closing"));
  assert.ok(closing !== undefined);

  await settler.tick(source);
  assert.equal(s.chain.sent, 0, "waits while the channel's requests are being served");
  assert.deepEqual(statuses, ["closing"], "and the channel takes no new ones");
  inFlight = 0;
  await settler.tick(source);
  assert.equal(s.chain.sent, 1);

  const late = s.settler(() => now);
  await late.track(ch, `chan:${ch}`, leg1Splits(vault));
  inFlight = 1;
  now = (started + 3600 - 19 * 60) * 1000;
  await late.tick(source);
  assert.equal(s.chain.sent, 2, "a stuck request cannot cost the whole claim");
});

test("both mints: the 402 offers every accepted mint, a session in the second mint opens, and an unlisted mint is refused", async () => {
  const circle = kp(60).publicKey.toBase58();
  const s = setup([circle]);
  const r402 = await s.door.handle(new Request(URL_, { method: "POST" }), CEILING, serves(1n));
  assert.equal(r402.status, 402);
  const body = (await r402.json()) as { accepts: { scheme: string; asset: string }[] };
  assert.deepEqual([...new Set(body.accepts.map((a) => a.asset))], [mint, circle], "x402 offers for the primary mint first, then the second");
  assert.equal(body.accepts.length, 4, "exact and batch for each mint");
  const challenges = r402.headers.get("www-authenticate") ?? "";
  assert.equal(challenges.match(/Payment id=/g)?.length, 2, "one MPP challenge per mint");

  const session = mpp(s, 1_000_000n, circle);
  const opened = await session.open(serves(7n));
  assert.equal(opened.status, 200, await opened.clone().text());
  assert.equal(opened.headers.get("x-cusp-channel"), session.channel);

  const other = kp(61).publicKey.toBase58();
  const refused = await mpp(setup([circle]), 1_000_000n, other).open(serves(7n));
  assert.equal(refused.status, 402);
  assert.match(((await refused.json()) as { problem?: { detail: string } }).problem?.detail ?? "", /not accepted/);
});
