import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, Transaction } from "@solana/web3.js";

import { openIx } from "../../src/payments/channels";
import { computeUnitLimitIx, cosignTransaction, decodeTransaction, keySigner, type Instruction } from "../../src/payments/solana";
import { b64url, challengeId, decodeOpenTx, fromB64url, jcs, OpenTxError } from "../../src/payments/wire";

const toWeb3 = (ix: Instruction) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })), data: Buffer.from(ix.data) });
const payer = Keypair.fromSeed(new Uint8Array(32).fill(31));
const feePayer = Keypair.fromSeed(new Uint8Array(32).fill(32));
const signer = Keypair.fromSeed(new Uint8Array(32).fill(33));
const mint = Keypair.fromSeed(new Uint8Array(32).fill(34)).publicKey.toBase58();
const vault = Keypair.fromSeed(new Uint8Array(32).fill(35)).publicKey.toBase58();
const blockhash = Keypair.fromSeed(new Uint8Array(32).fill(36)).publicKey.toBase58();

function openTx(opts: { v0?: boolean; extra?: Instruction[]; fee?: Keypair; sign?: boolean } = {}) {
  const { ix, channel } = openIx({ payer: payer.publicKey.toBase58(), rentPayer: feePayer.publicKey.toBase58(), payee: feePayer.publicKey.toBase58(), mint, authorizedSigner: signer.publicKey.toBase58(), salt: 7n, openSlot: 1000n, deposit: 2_000_000n, gracePeriod: 3600, splits: [{ recipient: vault, bps: 10000 }] });
  const ixs = [computeUnitLimitIx(200_000), ix, ...(opts.extra ?? [])].map(toWeb3);
  const fee = (opts.fee ?? feePayer).publicKey;
  let wire: Uint8Array;
  if (opts.v0) {
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: fee, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
    if (opts.sign !== false) tx.sign([payer]);
    wire = tx.serialize();
  } else {
    const tx = new Transaction({ feePayer: fee, recentBlockhash: blockhash }).add(...ixs);
    if (opts.sign !== false) tx.partialSign(payer);
    wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  }
  return { b64: Buffer.from(wire).toString("base64"), channel, wire };
}

test("JCS, base64url and the HMAC challenge id match node's own", () => {
  assert.equal(jcs({ b: 1, a: [true, "x", { d: null, c: 2 }] }), '{"a":[true,"x",{"c":2,"d":null}],"b":1}');
  const bytes = Uint8Array.from({ length: 50 }, (_, i) => i * 5);
  assert.equal(b64url(bytes), Buffer.from(bytes).toString("base64url"));
  assert.deepEqual(fromB64url(Buffer.from(bytes).toString("base64url")), bytes);
  const secret = new Uint8Array(32).fill(9);
  const p = { realm: "cusp", method: "solana", intent: "session", request: "eyJ9", expires: "2026-12-24T00:00:00Z" };
  assert.equal(challengeId(secret, p), createHmac("sha256", secret).update("cusp|solana|session|eyJ9|2026-12-24T00:00:00Z||").digest("base64url"));
});

test("decodes legacy and v0 opens built by web3.js; the fee-payer co-signature matches web3.js", async () => {
  for (const v0 of [false, true]) {
    const { b64, channel } = openTx({ v0 });
    const d = decodeOpenTx(b64, { feePayer: feePayer.publicKey.toBase58() });
    assert.equal(d.channel, channel);
    assert.equal(d.deposit, 2_000_000n);
    assert.equal(d.gracePeriod, 3600);
    assert.equal(d.version, v0 ? 0 : "legacy");
    assert.deepEqual(d.splits, [{ recipient: vault, bps: 10000 }]);
    const mine = await cosignTransaction(d.tx, keySigner(feePayer.secretKey));
    const theirs = v0 ? VersionedTransaction.deserialize(Buffer.from(b64, "base64")) : Transaction.from(Buffer.from(b64, "base64"));
    if (theirs instanceof VersionedTransaction) theirs.sign([feePayer]);
    else theirs.partialSign(feePayer);
    assert.equal(Buffer.from(mine).toString("hex"), Buffer.from(theirs.serialize()).toString("hex"));
    assert.equal(decodeTransaction(mine).signatures.length, 2);
  }
});

test("refuses opens CUSP must not co-sign", () => {
  const fee = feePayer.publicKey.toBase58();
  const code = (b64: string) => {
    try {
      decodeOpenTx(b64, { feePayer: fee });
      return "accepted";
    } catch (e) {
      return e instanceof OpenTxError ? e.code : String(e);
    }
  };
  assert.equal(code(openTx({ fee: signer }).b64), "wrong_fee_payer");
  assert.equal(code(openTx({ sign: false }).b64), "bad_payer_signature");
  const drain: Instruction = { programId: "11111111111111111111111111111111", keys: [{ pubkey: fee, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) };
  assert.equal(code(openTx({ extra: [drain] }).b64), "unexpected_instruction");
  assert.equal(code("not base64 at all!"), "malformed_transaction");
  const { wire } = openTx();
  const tampered = Uint8Array.from(wire);
  tampered[tampered.length - 40]! ^= 1; // flip a byte in the open data: the payer signature no longer verifies
  assert.ok(["bad_payer_signature", "malformed_open"].includes(code(Buffer.from(tampered).toString("base64"))));
});
