import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import {
  bidCommitment,
  bpsCeil,
  clusterConfig,
  CLUSTERS,
  defaultConfigParams,
  formatUsdc,
  MAINNET_USDC_MINT,
  voucherMessage,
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

test("signing domains carry no version suffix and match the program's layout", () => {
  const channel = Keypair.generate().publicKey;
  const m = voucherMessage(channel, 7n);
  assert.equal(m.length, 12 + 32 + 8, "\"CUSP-VOUCHER\" || channel || u64");
  assert.equal(new TextDecoder().decode(m.subarray(0, 12)), "CUSP-VOUCHER");
  assert.deepEqual(Array.from(m.subarray(12, 44)), Array.from(channel.toBytes()));
  assert.equal(Buffer.from(m.subarray(44)).readBigUInt64LE(), 7n);
  const salt = new Uint8Array(32);
  assert.equal(bidCommitment(channel, channel, 1n, 2n, salt).length, 32);
});

test("localnet is the default cluster; mainnet settles in Circle USDC", () => {
  assert.equal(clusterConfig().name, "localnet");
  assert.equal(clusterConfig().usdcMint, null);
  assert.equal(clusterConfig("localnet", "http://127.0.0.1:9999").rpcUrl, "http://127.0.0.1:9999");
  assert.equal(MAINNET_USDC_MINT.toBase58(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  assert.ok(clusterConfig("mainnet-beta").usdcMint?.equals(MAINNET_USDC_MINT));
  assert.deepEqual(Object.keys(CLUSTERS).sort(), ["localnet", "mainnet-beta"], "no devnet preset");
  assert.throws(() => clusterConfig("devnet" as never));
});

test("config parameters name every role explicitly", () => {
  const [guardian, attestor, feeRecipient] = [0, 1, 2].map(() => Keypair.generate().publicKey);
  const p = defaultConfigParams({ guardian, attestor, feeRecipient }, { minBidDeposit: 5n });
  assert.ok(p.guardian.equals(guardian) && p.attestor.equals(attestor) && p.feeRecipient.equals(feeRecipient));
  assert.equal(p.minBidDeposit, 5n);
  assert.equal(p.primaryFeeBps, 500);
});
