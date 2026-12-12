import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, MAINNET_USDC_MINT, PublicKey, sign } from "@cusp/sdk";
import { signingKeyOf } from "@cusp/sdk/node";
import { ComputeBudgetProgram, openIx, TransactionMessage, VersionedTransaction, type SplitEntry } from "@cusp/sdk/payment-channels";

import { decodeBase58, encodeBase58 } from "../src/shared/base58";
import { makeChallenge, MppError, parseCredential, verifyOpen, verifyProof, type SessionTerms } from "../src/spot/mpp-session";
import { b64url, challengeId, decodeOpenTx, jcs, OpenTxError } from "../src/spot/wire";
import { SOLANA_DEVNET_CAIP2, UptoError, uptoRequirements, verifyUptoHeader, type UptoTerms } from "../src/spot/x402-upto";

const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const feePayer = Keypair.generate();
const operator = Keypair.generate();
const payout = Keypair.generate().publicKey;
const client = Keypair.generate();
const blockhash = Keypair.generate().publicKey.toBase58();
const slot = 1_000;

function openTx(o: { payer?: Keypair; payee?: PublicKey; signer?: PublicKey; deposit?: bigint; grace?: number; splits?: SplitEntry[]; salt?: bigint; extra?: "compute" | "transfer" | "none"; feePayerKey?: PublicKey }) {
  const payer = o.payer ?? client;
  const fp = o.feePayerKey ?? feePayer.publicKey;
  const salt = o.salt ?? 42n;
  const { ix, channel } = openIx({
    payer: payer.publicKey,
    rentPayer: fp,
    payee: o.payee ?? fp,
    mint: MAINNET_USDC_MINT,
    authorizedSigner: o.signer ?? operator.publicKey,
    salt,
    openSlot: BigInt(slot),
    deposit: o.deposit ?? 2_000n,
    gracePeriod: o.grace ?? 900,
    splits: o.splits ?? [{ recipient: payout, bps: 10_000 }],
  });
  const ixs = [ix, { programId: MEMO, keys: [], data: Buffer.from("00112233445566778899aabbccddeeff") }];
  if (o.extra === "compute") ixs.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }));
  if (o.extra === "transfer") ixs.push({ programId: new PublicKey("11111111111111111111111111111111"), keys: [], data: Buffer.alloc(4) });
  const msg = new TransactionMessage({ payerKey: fp, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer]);
  return { channel, salt, b64: Buffer.from(tx.serialize()).toString("base64") };
}

test("base58 round-trips, leading zeros included", () => {
  for (const b of [new Uint8Array([0, 0, 1, 2, 255]), new Uint8Array(64).fill(9), Keypair.generate().publicKey.toBytes()]) {
    assert.deepEqual(decodeBase58(encodeBase58(b)), b);
  }
  assert.equal(encodeBase58(Keypair.generate().publicKey.toBytes()).length >= 32, true);
  assert.throws(() => decodeBase58("0OIl"));
});

test("JCS sorts keys, drops undefined, and keeps integers exact", () => {
  assert.equal(jcs({ b: 1, a: [true, "x", null], c: undefined, d: { z: 1, y: 2 } }), '{"a":[true,"x",null],"b":1,"d":{"y":2,"z":1}}');
});

test("decodeOpenTx accepts a reference-shaped open (with or without a compute-budget prefix) and reads it back", () => {
  for (const extra of ["none", "compute"] as const) {
    const t = openTx({ extra });
    const d = decodeOpenTx(t.b64, { feePayer: feePayer.publicKey });
    assert.ok(d.channel.equals(t.channel));
    assert.equal(d.deposit, 2_000n);
    assert.equal(d.gracePeriod, 900);
    assert.equal(d.splits.length, 1);
    assert.equal(d.memos.length, 1);
  }
});

test("decodeOpenTx refuses the wrong fee payer, extra instructions, and bytes changed after the payer signed", () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
      return "accepted";
    } catch (e) {
      return (e as OpenTxError).code;
    }
  };
  assert.equal(code(() => decodeOpenTx(openTx({}).b64, { feePayer: Keypair.generate().publicKey })), "wrong_fee_payer");
  assert.equal(code(() => decodeOpenTx(openTx({ extra: "transfer" }).b64, { feePayer: feePayer.publicKey })), "unexpected_instruction");
  const raw = Buffer.from(openTx({}).b64, "base64");
  raw[raw.length - 20] ^= 1; // inside the memo, after the payer signed
  assert.equal(code(() => decodeOpenTx(raw.toString("base64"), { feePayer: feePayer.publicKey })), "bad_payer_signature");
  assert.equal(code(() => decodeOpenTx("not a transaction", { feePayer: feePayer.publicKey })), "malformed_transaction");
});

const terms: UptoTerms = { network: SOLANA_DEVNET_CAIP2, asset: MAINNET_USDC_MINT, payTo: payout, feePayer: feePayer.publicKey, receiverAuthorizer: operator.publicKey, withdrawDelay: 900, maxTimeoutSeconds: 300 };

function uptoHeader(o: { amount?: bigint; ceiling?: bigint; splits?: SplitEntry[]; grace?: number; expiresIn?: number; acceptedOverride?: Record<string, unknown> } = {}) {
  const amount = o.amount ?? 2_000n;
  const acc = { ...uptoRequirements(terms, o.ceiling ?? amount, { blockhash, lastValidBlockHeight: 99, slot }), amount: amount.toString(), ...o.acceptedOverride };
  const t = openTx({ deposit: amount, splits: o.splits, grace: o.grace });
  const now = Math.floor(Date.now() / 1000);
  const payload = { from: client.publicKey.toBase58(), maxAmount: amount.toString(), expiresAt: now + (o.expiresIn ?? 300), validAfter: now, nonce: t.salt.toString(), openSlot: String(slot), channelId: t.channel.toBase58(), deposit: amount.toString(), authorizedSigner: operator.publicKey.toBase58(), openTransaction: t.b64 };
  return Buffer.from(JSON.stringify({ x402Version: 2, accepted: acc, payload })).toString("base64");
}

test("x402 upto: a well-formed authorization for this request's ceiling verifies", () => {
  const v = verifyUptoHeader(uptoHeader(), terms, 2_000n, Math.floor(Date.now() / 1000));
  assert.equal(v.maxAmount, 2_000n);
  assert.ok(v.splits[0].recipient.equals(payout));
});

test("x402 upto: overpaying, self-paying, short-grace and over-long authorizations are refused", () => {
  const now = Math.floor(Date.now() / 1000);
  const code = (h: string, ceiling = 2_000n) => {
    try {
      verifyUptoHeader(h, terms, ceiling, now);
      return "accepted";
    } catch (e) {
      return (e as UptoError).code;
    }
  };
  assert.equal(code(uptoHeader({ amount: 6_000n }), 2_000n), "invalid_upto_svm_amount_mismatch");
  assert.equal(code(uptoHeader({ splits: [{ recipient: client.publicKey, bps: 10_000 }] })), "invalid_open_transaction");
  assert.equal(code(uptoHeader({ grace: 1, acceptedOverride: { extra: { ...uptoRequirements(terms, 2_000n, { blockhash, lastValidBlockHeight: 99, slot }).extra, withdrawDelay: 1 } } })), "invalid_payment_requirements");
  assert.equal(code(uptoHeader({ grace: 1 })), "invalid_open_transaction");
  assert.equal(code(uptoHeader({ expiresIn: 86_400 })), "invalid_upto_svm_payload_expires_at_mismatch");
  assert.equal(code(uptoHeader({ acceptedOverride: { payTo: client.publicKey.toBase58() } })), "invalid_payment_requirements");
  assert.equal(code("e30="), "invalid_x402_version");
});

const secret = new Uint8Array(32).fill(3);
const sTerms: SessionTerms = {
  realm: "cusp-test",
  network: "localnet",
  currency: MAINNET_USDC_MINT,
  decimals: 6,
  payee: feePayer.publicKey,
  operator: operator.publicKey,
  pricePerToken: 50n,
  suggestedDeposit: 1_000_000n,
  minimumDeposit: 1_000n,
  gracePeriodSeconds: 900,
  splits: [],
  idleTimeoutSeconds: 3_600,
  challengeTtlMs: 300_000,
};

function proof(k: Keypair, challenge: string, channel: PublicKey) {
  const msg = Buffer.from(jcs({ channelId: channel.toBase58(), domain: "mpp-session-auth-v1", payer: k.publicKey.toBase58(), sessionChallengeId: challenge }));
  return { type: "proof", challengeId: challenge, payer: k.publicKey.toBase58(), signature: encodeBase58(sign(signingKeyOf(k), msg)) };
}

function mppOpen(o: { proofBy?: Keypair; deposit?: bigint; grace?: number } = {}) {
  const now = Date.now();
  const c = makeChallenge(secret, sTerms, { blockhash, slot }, now);
  const t = openTx({ payee: feePayer.publicKey, splits: [], deposit: o.deposit ?? 10_000n, grace: o.grace ?? 900 });
  const payload = {
    action: "open",
    channelId: t.channel.toBase58(),
    payer: client.publicKey.toBase58(),
    payee: feePayer.publicKey.toBase58(),
    mint: MAINNET_USDC_MINT.toBase58(),
    authorizedSigner: operator.publicKey.toBase58(),
    salt: t.salt.toString(),
    depositAmount: (o.deposit ?? 10_000n).toString(),
    gracePeriodSeconds: o.grace ?? 900,
    openSlot: String(slot),
    authentication: proof(o.proofBy ?? client, c.id, t.channel),
    transaction: t.b64,
  };
  return { c, t, auth: `Payment ${b64url(JSON.stringify({ challenge: c, payload }))}`, now };
}

test("MPP: the challenge id is the HMAC binding of its parameters", () => {
  const c = makeChallenge(secret, sTerms, { blockhash, slot }, Date.now());
  assert.equal(c.id, challengeId(secret, c));
  assert.notEqual(c.id, challengeId(new Uint8Array(32), c));
});

test("MPP: a valid open verifies; a forged challenge, a stolen proof, a short deposit and a changed grace are refused", () => {
  const ok = mppOpen();
  const cred = parseCredential(ok.auth, secret, ok.now);
  const v = verifyOpen(cred, sTerms, BigInt(slot + 10));
  assert.ok(v.channel.equals(ok.t.channel));

  const problem = (fn: () => unknown) => {
    try {
      fn();
      return "accepted";
    } catch (e) {
      return (e as MppError).problem;
    }
  };
  const forged = { ...ok.c, request: b64url(jcs({ hacked: true })) };
  assert.equal(problem(() => parseCredential(`Payment ${b64url(JSON.stringify({ challenge: forged, payload: {} }))}`, secret, ok.now)), "invalid-challenge");
  assert.equal(problem(() => parseCredential(ok.auth, secret, ok.now + 600_000)), "invalid-challenge");
  const stolen = mppOpen({ proofBy: Keypair.generate() });
  assert.equal(problem(() => verifyOpen(parseCredential(stolen.auth, secret, stolen.now), sTerms, BigInt(slot))), "verification-failed");
  const small = mppOpen({ deposit: 10n });
  assert.equal(problem(() => verifyOpen(parseCredential(small.auth, secret, small.now), sTerms, BigInt(slot))), "verification-failed");
  const short = mppOpen({ grace: 1 });
  assert.equal(problem(() => verifyOpen(parseCredential(short.auth, secret, short.now), sTerms, BigInt(slot))), "verification-failed");
  assert.equal(problem(() => verifyOpen(cred, sTerms, BigInt(slot + 5_000))), "verification-failed");
  assert.equal(problem(() => parseCredential("Bearer abc", secret, ok.now)), "malformed-credential");
});

test("MPP: the bearer proof verifies only for its payer and channel", () => {
  const ch = Keypair.generate().publicKey;
  const p = proof(client, "cid", ch);
  assert.equal(verifyProof(p, ch.toBase58()).payer, client.publicKey.toBase58());
  assert.throws(() => verifyProof(p, Keypair.generate().publicKey.toBase58()));
  assert.throws(() => verifyProof({ ...p, payer: Keypair.generate().publicKey.toBase58() }, ch.toBase58()));
});

test("the gateway's front door is off unless CUSP_SPOT_FRONT_DOOR=1, and refuses to start half-configured", async () => {
  const { frontDoorFromEnv } = await import("../src/spot/front-door");
  const { Connection } = await import("@cusp/sdk");
  const o = { connection: new Connection("http://127.0.0.1:1"), mint: MAINNET_USDC_MINT, cluster: "localnet", loadKeypair: () => Keypair.generate() };
  assert.equal(frontDoorFromEnv({}, o), null);
  assert.throws(() => frontDoorFromEnv({ CUSP_SPOT_FRONT_DOOR: "1" }, o), /CUSP_SPOT_UPSTREAM/);
  assert.throws(() => frontDoorFromEnv({ CUSP_SPOT_FRONT_DOOR: "1", CUSP_SPOT_UPSTREAM: "http://x", CUSP_SPOT_PAYEE_KEY: "a", CUSP_SPOT_OPERATOR_KEY: "b", CUSP_SPOT_PAYOUT: Keypair.generate().publicKey.toBase58(), CUSP_SPOT_ADMISSION: "lenient" }, o), /K1/);
});
