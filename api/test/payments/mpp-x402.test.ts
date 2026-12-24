import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";
import { ed25519 } from "@noble/curves/ed25519";
import { Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { leg1Splits } from "../../src/payments/admission";
import { openIx } from "../../src/payments/channels";
import { makeChallenge, MppError, parseCredential, verifyOpen, type SessionTerms } from "../../src/payments/mpp";
import { associatedTokenAddress, computeUnitLimitIx, TOKEN_PROGRAM, type Instruction } from "../../src/payments/solana";
import { b64url, jcs } from "../../src/payments/wire";
import { exactRequirements, verifyExact, X402Error, type ExactTerms, type PaymentPayload } from "../../src/payments/x402";

const kp = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const payer = kp(41);
const lifecycle = kp(42);
const operator = kp(43).publicKey.toBase58();
const vault = kp(44).publicKey.toBase58();
const mint = kp(45).publicKey.toBase58();
const blockhash = kp(46).publicKey.toBase58();
const secret = new Uint8Array(32).fill(7);
const toWeb3 = (ix: Instruction) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })), data: Buffer.from(ix.data) });

const terms: SessionTerms = {
  realm: "cusp.test",
  network: "localnet",
  currency: mint,
  decimals: 6,
  payee: lifecycle.publicKey.toBase58(),
  operator,
  pricePerToken: 10n,
  suggestedDeposit: 2_000_000n,
  minimumDeposit: 500_000n,
  gracePeriodSeconds: 3600,
  splits: leg1Splits(vault),
  idleTimeoutSeconds: 3600,
  challengeTtlMs: 300_000,
};

function openCredential(opts: { grace?: number; proofPayer?: Keypair; tamper?: boolean } = {}) {
  const now = Date.now();
  const c = makeChallenge(secret, terms, { blockhash, slot: 5000 }, now);
  const { ix, channel } = openIx({ payer: payer.publicKey.toBase58(), rentPayer: terms.payee, payee: terms.payee, mint, authorizedSigner: operator, salt: 9n, openSlot: 4990n, deposit: 1_000_000n, gracePeriod: opts.grace ?? 3600, splits: terms.splits });
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: lifecycle.publicKey, recentBlockhash: blockhash, instructions: [computeUnitLimitIx(200_000), ix].map(toWeb3) }).compileToV0Message());
  tx.sign([payer]);
  const prover = opts.proofPayer ?? payer;
  const proofMsg = new TextEncoder().encode(jcs({ channelId: channel, domain: "mpp-session-auth-v1", payer: prover.publicKey.toBase58(), sessionChallengeId: c.id }));
  const authentication = { type: "proof", challengeId: c.id, payer: prover.publicKey.toBase58(), signature: encodeBase58(ed25519.sign(proofMsg, prover.secretKey.slice(0, 32))) };
  const payload = { action: "open", channelId: channel, payer: payer.publicKey.toBase58(), payee: terms.payee, mint, authorizedSigner: operator, salt: "9", depositAmount: "1000000", openSlot: "4990", gracePeriodSeconds: opts.grace ?? 3600, transaction: Buffer.from(tx.serialize()).toString("base64"), authentication };
  const challenge = opts.tamper ? { ...c, realm: "evil" } : c;
  return { header: `Payment ${b64url(JSON.stringify({ challenge, payload }))}`, channel, now };
}

test("MPP session: a pay-shaped open verifies against CUSP's own challenge", () => {
  const { header, channel, now } = openCredential();
  const v = verifyOpen(parseCredential(header, secret, now), terms, 5100n);
  assert.equal(v.channel, channel);
  assert.equal(v.deposit, 1_000_000n);
  assert.deepEqual(v.splits, terms.splits);
});

test("MPP session refuses an altered challenge, a foreign proof and a grace CUSP did not offer", () => {
  const problem = (f: () => unknown) => {
    try {
      f();
      return "accepted";
    } catch (e) {
      return e instanceof MppError ? `${e.problem}: ${e.message}` : String(e);
    }
  };
  const t = openCredential({ tamper: true });
  assert.match(problem(() => parseCredential(t.header, secret, t.now)), /^invalid-challenge/);
  const f = openCredential({ proofPayer: kp(50) });
  assert.match(problem(() => verifyOpen(parseCredential(f.header, secret, f.now), terms, 5100n)), /payer is not the channel payer/);
  const g = openCredential({ grace: 60 });
  assert.match(problem(() => verifyOpen(parseCredential(g.header, secret, g.now), terms, 5100n)), /grace period/);
  const late = openCredential();
  assert.match(problem(() => verifyOpen(parseCredential(late.header, secret, late.now), terms, 7000n)), /window of the current slot/);
});

// ---------------------------------------------------------------- x402 exact

const xterms: ExactTerms = { network: "solana:localnet", asset: mint, decimals: 6, payTo: vault, feePayer: lifecycle.publicKey.toBase58(), maxTimeoutSeconds: 60 };

function transferChecked(src: string, dest: string, owner: string, amount: bigint, decimals = 6): Instruction {
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  data[9] = decimals;
  return { programId: TOKEN_PROGRAM, keys: [{ pubkey: src, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }], data };
}
const memo = (s: string): Instruction => ({ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", keys: [], data: new TextEncoder().encode(s) });

function exactPayment(ixs: Instruction[], opts: { legacy?: boolean; sign?: boolean } = {}): PaymentPayload {
  const instructions = ixs.map(toWeb3);
  let wire: Uint8Array;
  if (opts.legacy) {
    const tx = new Transaction({ feePayer: lifecycle.publicKey, recentBlockhash: blockhash }).add(...instructions);
    if (opts.sign !== false) tx.partialSign(payer);
    wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  } else {
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: lifecycle.publicKey, recentBlockhash: blockhash, instructions }).compileToV0Message());
    if (opts.sign !== false) tx.sign([payer]);
    wire = tx.serialize();
  }
  return { x402Version: 2, accepted: exactRequirements(xterms, 300_000n), payload: { transaction: Buffer.from(wire).toString("base64") } };
}

const P = payer.publicKey.toBase58();
const srcAta = associatedTokenAddress(mint, P);
const vaultAta = associatedTokenAddress(mint, vault);

test("x402 exact: a standard-wallet payment verifies (v0 and legacy)", () => {
  for (const legacy of [false, true]) {
    const v = verifyExact(exactPayment([computeUnitLimitIx(20_000), transferChecked(srcAta, vaultAta, P, 300_000n), memo("ab".repeat(16))], { legacy }), xterms, 300_000n);
    assert.equal(v.payer, P);
    assert.equal(v.amount, 300_000n);
  }
});

test("x402 exact refuses what a sponsor must not sign", () => {
  const code = (p: PaymentPayload, amount = 300_000n) => {
    try {
      verifyExact(p, xterms, amount);
      return "accepted";
    } catch (e) {
      return e instanceof X402Error ? e.code : String(e);
    }
  };
  const F = lifecycle.publicKey.toBase58();
  assert.equal(code(exactPayment([transferChecked(associatedTokenAddress(mint, F), vaultAta, F, 300_000n)], { sign: false })), "invalid_exact_svm_payload_fee_payer_not_isolated");
  assert.equal(code(exactPayment([transferChecked(srcAta, associatedTokenAddress(mint, P), P, 300_000n)])), "invalid_exact_svm_payload_recipient");
  assert.equal(code(exactPayment([transferChecked(srcAta, vaultAta, P, 299_999n)])), "invalid_exact_svm_payload_amount");
  assert.equal(code(exactPayment([transferChecked(srcAta, vaultAta, P, 300_000n), transferChecked(srcAta, vaultAta, P, 300_000n)])), "invalid_exact_svm_payload_transaction_instructions_order");
  assert.equal(code(exactPayment([memo("x"), transferChecked(srcAta, vaultAta, P, 300_000n)])), "invalid_exact_svm_payload_transaction_instructions_order");
  const sys: Instruction = { programId: "11111111111111111111111111111111", keys: [{ pubkey: P, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) };
  assert.equal(code(exactPayment([transferChecked(srcAta, vaultAta, P, 300_000n), sys])), "invalid_exact_svm_payload_unknown_instruction");
  assert.equal(code(exactPayment([transferChecked(srcAta, vaultAta, P, 300_000n)], { sign: false })), "invalid_exact_svm_payload_signature");
  assert.equal(code(exactPayment([transferChecked(srcAta, vaultAta, P, 300_000n)]), 400_000n), "invalid_exact_svm_payload_requirements_mismatch");
});

// ---------------------------------------------------------------- x402 batch-settlement

import { voucherPayload } from "../../src/payments/voucher";
import { batchRequirements, verifyBatchOpen, type BatchTerms } from "../../src/payments/x402";

const bterms: BatchTerms = { network: "solana:localnet", asset: mint, decimals: 6, payTo: vault, feePayer: lifecycle.publicKey.toBase58(), receiverAuthorizer: operator, withdrawDelay: 3600, minDeposit: 1_000_000n, maxTimeoutSeconds: 300 };

function batchDeposit(opts: { splits?: { recipient: string; bps: number }[]; cumulative?: bigint; deposit?: bigint } = {}): PaymentPayload {
  const deposit = opts.deposit ?? 1_000_000n;
  const { ix, channel } = openIx({ payer: P, rentPayer: bterms.feePayer, payee: bterms.feePayer, mint, authorizedSigner: P, salt: 77n, openSlot: 4990n, deposit, gracePeriod: 3600, splits: opts.splits ?? leg1Splits(vault) });
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: lifecycle.publicKey, recentBlockhash: blockhash, instructions: [computeUnitLimitIx(200_000), ix, memo("binding"), memo("ab".repeat(16))].map(toWeb3) }).compileToV0Message());
  tx.sign([payer]);
  const cumulative = opts.cumulative ?? 2_000n;
  const signature = encodeBase58(ed25519.sign(voucherPayload(channel, cumulative, 0n), payer.secretKey.slice(0, 32)));
  return {
    x402Version: 2,
    accepted: batchRequirements(bterms, 2_000n),
    payload: {
      type: "deposit",
      channelConfig: { payer: P, payerAuthorizer: P, receiver: vault, receiverAuthorizer: operator, token: mint, withdrawDelay: 3600, salt: "77", openSlot: 4990 },
      voucher: { channelId: channel, maxClaimableAmount: cumulative.toString(), expiresAt: 0, signature },
      deposit: { amount: deposit.toString(), transaction: Buffer.from(tx.serialize()).toString("base64") },
    },
  };
}

test("x402 batch-settlement: a client deposit opening the hub's channel shape verifies", () => {
  const v = verifyBatchOpen(batchDeposit(), bterms, 2_000n, 5000n);
  assert.equal(v.deposit, 1_000_000n);
  assert.equal(v.voucher.cumulative, "2000");
  assert.equal(v.voucher.signer, P);
  assert.match(v.voucher.signature, /^[0-9a-f]{128}$/);
});

test("x402 batch-settlement refuses a deposit that pays someone else or over-claims", () => {
  const code = (p: PaymentPayload, slot = 5000n) => {
    try {
      verifyBatchOpen(p, bterms, 2_000n, slot);
      return "accepted";
    } catch (e) {
      return e instanceof X402Error ? `${e.code}: ${e.message}` : String(e);
    }
  };
  assert.match(code(batchDeposit({ splits: [{ recipient: P, bps: 10000 }] })), /not 100% to payTo/);
  assert.match(code(batchDeposit({ cumulative: 3_000n })), /first voucher must be 2000/);
  assert.match(code(batchDeposit({ deposit: 1_000n })), /does not cover one request/);
  assert.match(code(batchDeposit(), 9000n), /window of the current slot/);
});
