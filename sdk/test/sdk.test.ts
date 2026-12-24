import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import { pcVoucherPayload, signPcVoucher, verifyPcVoucher } from "../src/payment-channels";
import {
  bpsCeil,
  buildManifest,
  checkManifest,
  formatUsdc,
  MAINNET_USDC_MINT,
  manifestHashHex,
  newSigningKey,
  pricePerM,
  requestHash,
  responseHash,
  signReceipt,
  signRequest,
  usdc,
  valueCeil,
  verifyReceipt,
  verifyRequestAuth,
  type ServeReceipt,
} from "../src/index";
import * as root from "../src/index";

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

test("v0 receipts (Agent Registry mirror delivery outcomes) detect tampering and wrong weights", () => {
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
  assert.ok(verifyReceipt(signed, { receiptSigners: [newSigningKey().publicKey, key.publicKey], weightsHash: "ab".repeat(32), requestHash: requestHash(body), responseText: "hello" }).ok);
  assert.ok(!verifyReceipt({ ...signed, receipt: { ...r, totalTokens: 5, completionTokens: 2 } }).ok, "re-metered receipt");
  assert.ok(!verifyReceipt(signed, { weightsHash: "cd".repeat(32) }).ok, "substituted model");
  assert.ok(!verifyReceipt(signed, { responseText: "other" }).ok, "different output");
  assert.ok(!verifyReceipt(signed, { receiptSigners: [newSigningKey().publicKey] }).ok, "unregistered signer");
});

test("provider manifests match the chain or are refused", () => {
  const authority = Keypair.generate().publicKey;
  const [r1, r2, st] = [newSigningKey().publicKey, newSigningKey().publicKey, newSigningKey().publicKey];
  const m = buildManifest({ provider: authority, name: "Atlas", endpoints: ["http://127.0.0.1:18201/"], receiptSigners: [r1, r2], statementSigner: st });
  assert.equal(m.endpoints[0], "http://127.0.0.1:18201");
  const chain = { authority, manifestHash: manifestHashHex(m), receiptSigners: [r1, r2], statementSigner: st };
  assert.ok(checkManifest(m, chain).ok);
  assert.equal(manifestHashHex({ ...m }), manifestHashHex(JSON.parse(JSON.stringify(m))), "hash is stable over a JSON round trip");
  assert.ok(!checkManifest({ ...m, endpoints: ["http://evil"] }, chain).ok, "edited manifest");
  assert.ok(!checkManifest(m, { ...chain, receiptSigners: [r1] }).ok, "signer rotated out on chain");
  assert.ok(!checkManifest(m, { ...chain, authority: Keypair.generate().publicKey }).ok, "another provider");
  assert.throws(() => buildManifest({ provider: authority, name: "x", endpoints: ["a"], receiptSigners: [], statementSigner: st }));
});

test("Foundation vouchers: the 50-byte layout, and they verify only for their signer, channel and amount", () => {
  const key = newSigningKey();
  const channel = Keypair.generate().publicKey;
  const m = pcVoucherPayload(channel, 7n, -1n);
  assert.equal(m.length, 50, "[0x56, 0x01] || channel || u64 || i64");
  assert.deepEqual(Array.from(m.subarray(0, 2)), [0x56, 0x01]);
  assert.deepEqual(Array.from(m.subarray(2, 34)), Array.from(channel.toBytes()));
  assert.equal(Buffer.from(m.subarray(34, 42)).readBigUInt64LE(), 7n);
  assert.equal(Buffer.from(m.subarray(42)).readBigInt64LE(), -1n);
  const v = signPcVoucher(key, channel, 450n * M);
  assert.ok(verifyPcVoucher(v));
  assert.ok(!verifyPcVoucher({ ...v, cumulative: (451n * M).toString() }));
  assert.ok(!verifyPcVoucher({ ...v, channel: Keypair.generate().publicKey.toBase58() }));
  assert.ok(!verifyPcVoucher({ ...v, signer: newSigningKey().publicKey.toBase58() }));
});

const owner = Keypair.generate().publicKey.toBase58();
const req = { method: "POST", path: "/v1/chat/completions", owner, channel: null, body: '{"model":"m"}' };

test("a signed request verifies, and only for exactly what was signed", () => {
  const k = newSigningKey();
  const now = 1_800_000_000;
  const h = signRequest(k, req, now);
  const ok = verifyRequestAuth(h, req, now);
  assert.ok(ok.ok && ok.signer.equals(k.publicKey));
  for (const changed of [{ body: '{"model":"n"}' }, { owner: Keypair.generate().publicKey.toBase58() }, { channel: "x" }, { path: "/v1/node/vouchers" }, { method: "GET" }]) {
    assert.equal(verifyRequestAuth(h, { ...req, ...changed }, now).ok, false, JSON.stringify(changed));
  }
});

test("an unsigned, malformed, stale or foreign-signed request is refused", () => {
  const k = newSigningKey();
  const now = 1_800_000_000;
  assert.equal(verifyRequestAuth(undefined, req, now).ok, false);
  assert.equal(verifyRequestAuth("Bearer sk-123", req, now).ok, false);
  assert.equal(verifyRequestAuth(signRequest(k, req, now - 121), req, now).ok, false);
  assert.equal(verifyRequestAuth(signRequest(k, req, now + 121), req, now).ok, false);
  const other = newSigningKey();
  const forged = signRequest(k, req, now).replace(k.publicKey.toBase58(), other.publicKey.toBase58());
  assert.equal(verifyRequestAuth(forged, req, now).ok, false);
});

test("the root exports the v2 surface and none of the forward market", () => {
  for (const name of ["CuspApi", "checkCompletion", "checkChunks", "ChatAssembler", "verifyReceiptV1", "requestHashV1", "signRequest", "verifyRequestAuth", "PublicKey"]) assert.ok(name in root, name);
  for (const name of ["createCuspClient", "CuspClient", "CuspGatewaySession", "bidCommitment", "pdas", "scoreBreakdown", "haltedSecs", "CUSP_IDL"]) assert.ok(!(name in root), name);
  assert.ok(new PublicKey(MAINNET_USDC_MINT.toBytes()).equals(MAINNET_USDC_MINT));
});
