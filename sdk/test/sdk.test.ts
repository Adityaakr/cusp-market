import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import {
  bidCommitment,
  blockClock,
  buildManifest,
  checkManifest,
  ed25519Multi,
  EVENT_IX_TAG,
  haltedSecs,
  manifestHashHex,
  minTpmFor,
  OPEN_SIGNER_POLICY,
  VOUCHER_LEN,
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
  const e = signVoucher(key, channel, 450n * M, 1_900_000_000n);
  assert.ok(verifyVoucher(e, key.publicKey));
  assert.ok(!verifyVoucher({ ...e, expiresAt: "1900000001" }, key.publicKey), "expiry is signed");
  assert.ok(!verifyVoucher({ ...e, expiresAt: undefined }, key.publicKey), "absent expiry means 0, a different message");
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
  assert.ok(verifyReceipt(signed, { receiptSigners: [newSigningKey().publicKey, key.publicKey], weightsHash: "ab".repeat(32), requestHash: requestHash(body), responseText: "hello" }).ok);
  assert.ok(!verifyReceipt({ ...signed, receipt: { ...r, totalTokens: 5, completionTokens: 2 } }).ok, "re-metered receipt");
  assert.ok(!verifyReceipt(signed, { weightsHash: "cd".repeat(32) }).ok, "substituted model");
  assert.ok(!verifyReceipt(signed, { responseText: "other" }).ok, "different output");
  assert.ok(!verifyReceipt(signed, { receiptSigners: [newSigningKey().publicKey] }).ok, "unregistered signer");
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

test("vouchers use the Foundation's 50-byte layout, as the program reads it", () => {
  const channel = Keypair.generate().publicKey;
  const m = voucherMessage(channel, 7n, -1n);
  assert.equal(m.length, VOUCHER_LEN, "[0x56, 0x01] || channel || u64 || i64");
  assert.deepEqual(Array.from(m.subarray(0, 2)), [0x56, 0x01]);
  assert.deepEqual(Array.from(m.subarray(2, 34)), Array.from(channel.toBytes()));
  assert.equal(Buffer.from(m.subarray(34, 42)).readBigUInt64LE(), 7n);
  assert.equal(Buffer.from(m.subarray(42)).readBigInt64LE(), -1n);
  assert.deepEqual(Array.from(voucherMessage(channel, 7n).subarray(42)), [0, 0, 0, 0, 0, 0, 0, 0], "no expiry is 0");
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

test("default parameters meet the program's P-17 invariants", () => {
  const p = defaultConfigParams({ minBidDeposit: 5n });
  assert.equal(p.minBidDeposit, 5n);
  assert.equal(p.primaryFeeBps, 500);
  // Mirrors math::check_default_economics: a full default costs the provider at least the margin.
  assert.ok(p.bondBps + p.primaryFeeBps >= p.advanceBps + p.bondMarginBps, "bond + fee >= advance + margin");
  assert.ok(p.penaltyBps + p.primaryFeeBps >= p.bondMarginBps, "penalty + fee >= margin");
  assert.equal(p.bondBps, 3_500);
  assert.equal(OPEN_SIGNER_POLICY.mode, "selfCustody");
});

test("the throughput floor helper returns the program's boundary", () => {
  // tests/economics.rs: 1,000M over 30 days at 1.5x coverage needs 34,723 tokens a minute, and 34,722 fails.
  assert.equal(minTpmFor(1_000n * M, 30 * 86_400, 15_000), 34_723n);
  assert.throws(() => minTpmFor(1n, 59, 15_000));
});

test("halts stop block clocks up to the cap, and the clock never runs backwards", () => {
  const H = 3_600;
  const c = { paused: true, pauseExpiresAt: 1_000 + 72 * H, frozenUntil: 0, haltAccumSecs: 0, haltStartedAt: 1_000 };
  assert.equal(haltedSecs(c, 1_000 + H), H);
  assert.equal(haltedSecs(c, 1_000 + 100 * H), 72 * H, "a lapsed pause stops the clock only while it held");
  const b = { haltBase: 0, maxClockStopSecs: 24 * H };
  assert.equal(blockClock(b, c, 1_000 + 10 * H), 1_000);
  assert.equal(blockClock(b, c, 1_000 + 50 * H), 1_000 + 26 * H, "capped at a day");
  assert.equal(blockClock({ ...b, haltBase: 72 * H }, c, 1_000 + 100 * H), 1_000 + 100 * H, "halts before listing do not count");
  let last = -Infinity;
  for (let t = 0; t < 120 * H; t += 997) {
    const now = blockClock(b, c, t);
    assert.ok(now >= last);
    last = now;
  }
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

test("one ed25519 instruction carries a batch, every index pointing at itself", () => {
  const keys = [newSigningKey(), newSigningKey()];
  const channel = Keypair.generate().publicKey;
  const entries = keys.map((k, i) => ({ publicKey: k.publicKey.toBytes(), message: voucherMessage(channel, BigInt(i)), signature: new Uint8Array(64).fill(i) }));
  const ix = ed25519Multi(entries);
  const d = ix.data;
  assert.equal(d[0], 2);
  assert.equal(d.length, 2 + 14 * 2 + 2 * (32 + 64 + VOUCHER_LEN));
  for (let i = 0; i < 2; i++) {
    const o = 2 + 14 * i;
    const [sig, sigIx, pk, pkIx, msg, len, msgIx] = [0, 2, 4, 6, 8, 10, 12].map((k) => d.readUInt16LE(o + k));
    assert.deepEqual([sigIx, pkIx, msgIx], [0xffff, 0xffff, 0xffff]);
    assert.equal(len, VOUCHER_LEN);
    assert.deepEqual(Array.from(d.subarray(pk, pk + 32)), Array.from(entries[i].publicKey));
    assert.deepEqual(Array.from(d.subarray(sig, sig + 64)), Array.from(entries[i].signature));
    assert.deepEqual(Array.from(d.subarray(msg, msg + len)), Array.from(entries[i].message));
  }
  assert.equal(Buffer.from(EVENT_IX_TAG).toString("hex"), "e445a52e51cb9a1d");
});

test("the event authority is the program's __event_authority PDA", () => {
  const [expected] = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], pdas.programId);
  assert.ok(pdas.eventAuthority().equals(expected));
});
