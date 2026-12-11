import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import {
  bpsCeil,
  formatUsdc,
  newSigningKey,
  pdas,
  pricePerM,
  requestHash,
  responseHash,
  scoreBreakdown,
  signReceipt,
  signVoucher,
  usdc,
  valueCeil,
  verifyReceipt,
  verifyVoucher,
  type ServeReceipt,
} from "../src/index";

const M = 1_000_000n;

test("units follow the product doc's worked example", () => {
  const price = pricePerM("0.30");
  assert.equal(price, 300_000n);
  assert.equal(valueCeil(1_000n * M, price), usdc(300));
  const cost = valueCeil(150n * M, pricePerM("0.33"));
  assert.equal(formatUsdc(cost - bpsCeil(cost, 100)), "$49.005");
  assert.equal(formatUsdc(usdc("130.995")), "$130.995");
  assert.equal(formatUsdc(1n), "$0.000001");
  assert.equal(formatUsdc(usdc(1234)), "$1,234.00");
});

test("vouchers verify only for their signer, channel and amount", () => {
  const key = newSigningKey();
  const channel = Keypair.generate().publicKey;
  const v = signVoucher(key, channel, 450n * M);
  assert.ok(verifyVoucher(v, key.publicKey));
  assert.ok(!verifyVoucher({ ...v, cumulative: (451n * M).toString() }, key.publicKey));
  assert.ok(!verifyVoucher({ ...v, channel: Keypair.generate().publicKey.toBase58() }, key.publicKey));
  assert.ok(!verifyVoucher(v, newSigningKey().publicKey));
});

test("receipts detect tampering and wrong weights", () => {
  const key = newSigningKey();
  const body = { model: "llama", messages: [{ role: "user", content: "hi" }], max_tokens: 16 };
  const r: ServeReceipt = {
    v: 1,
    provider: Keypair.generate().publicKey.toBase58(),
    signer: key.publicKey.toBase58(),
    block: null,
    channel: null,
    model: "llama",
    weightsHash: "ab".repeat(32),
    requestHash: requestHash(body),
    responseHash: responseHash("hello"),
    promptTokens: 3,
    completionTokens: 1,
    totalTokens: 4,
    latencyMs: 12,
    servedAt: 0,
    nonce: "00",
  };
  const signed = signReceipt(key, r);
  assert.ok(verifyReceipt(signed, { receiptSigner: key.publicKey, weightsHash: "ab".repeat(32), requestHash: requestHash(body), responseText: "hello" }).ok);
  assert.ok(!verifyReceipt({ ...signed, receipt: { ...r, totalTokens: 5, completionTokens: 2 } }).ok, "re-metered receipt");
  assert.ok(!verifyReceipt(signed, { weightsHash: "cd".repeat(32) }).ok, "substituted model");
  assert.ok(!verifyReceipt(signed, { responseText: "other" }).ok, "different output");
});

test("score matches the program", () => {
  const base = { probesOk: 0n, probesTotal: 0n, spotChecksPassed: 0, spotChecksFailed: 0, latencyMsSum: 0n, latencySamples: 0n };
  assert.equal(scoreBreakdown({ ...base, tokensDelivered: 900n * M, tokensMissed: 100n * M }).scoreBps, 7_000);
  const s = scoreBreakdown({ tokensDelivered: 900n * M, tokensMissed: 100n * M, probesOk: 9n, probesTotal: 10n, spotChecksPassed: 3, spotChecksFailed: 1, latencyMsSum: 1_200n, latencySamples: 4n });
  assert.equal(s.scoreBps, 8_800);
  assert.equal(s.components.latency.avgMs, 300);
  assert.equal(scoreBreakdown({ ...base, tokensDelivered: 0n, tokensMissed: 0n }).rated, false);
});

test("pdas are stable", () => {
  assert.equal(pdas.programId.toBase58(), "7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM");
  const a = pdas.block(new PublicKey("11111111111111111111111111111112"), 0n);
  assert.ok(a.equals(pdas.block(new PublicKey("11111111111111111111111111111112"), 0)));
});
