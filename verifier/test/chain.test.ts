import { strict as assert } from "node:assert";
import { test } from "node:test";

import { Keypair } from "@solana/web3.js";

import { decodeAnchor, decodeStats, scoreLeafFile } from "../src/chain/anchor";
import { anchorEpochIx, AnchorKind, discriminator, pdas, postScoreIx, ProviderStatus, setProviderStatusIx } from "../src/chain/program";

test("program v2 encoding: discriminators match the IDL; anchor and post_score data are laid out as Borsh", () => {
  // From sdk/src/program/idl/cusp.json.
  assert.deepEqual([...discriminator("anchor_epoch")], [131, 49, 50, 98, 248, 205, 21, 238]);
  assert.deepEqual([...discriminator("post_score")], [127, 223, 222, 154, 161, 111, 88, 150]);
  assert.deepEqual([...discriminator("attest_model_claim")], [236, 226, 5, 33, 94, 76, 254, 244]);
  assert.deepEqual([...discriminator("fund_dev_vaults")], [183, 166, 136, 194, 172, 176, 255, 50]);
  const poster = Keypair.generate().publicKey;
  const a = anchorEpochIx({ poster, kind: AnchorKind.Score, epoch: 20810, root: "11".repeat(32), leavesHash: "22".repeat(32), uri: "cusp:scores:20810", count: 3 });
  assert.equal(a.data.length, 8 + 1 + 8 + 32 + 32 + 4 + 17 + 4);
  assert.equal(a.data[8], 2);
  assert.equal(a.data.readBigUInt64LE(9), 20810n);
  assert.equal(a.data.readUInt32LE(a.data.length - 4), 3);
  const p = postScoreIx({ payer: poster, epoch: 20810, leaf: { provider: poster.toBase58(), manifestRoot: "33".repeat(32), scoreBps: 9576, rBps: 1, vBps: 2, lBps: 3, tBps: 4, n: 77 }, proof: ["44".repeat(32), "55".repeat(32)] });
  assert.equal(p.data.length, 8 + 8 + 32 + 32 + 10 + 4 + 4 + 64);
  assert.equal(p.data.readUInt16LE(8 + 8 + 64), 9576);
  assert.equal(p.data.readUInt32LE(8 + 8 + 64 + 10 + 4), 2);
});

test("set_provider_status: the IDL's discriminator and accounts, status then reason", () => {
  const [attestor, provider] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
  const ix = setProviderStatusIx({ attestor, provider, status: ProviderStatus.Probation, reasonHash: "ab".repeat(32) });
  assert.deepEqual([...ix.data.subarray(0, 8)], [55, 181, 28, 62, 63, 65, 48, 141]);
  assert.equal(ix.data.length, 41);
  assert.equal(ix.data[8], 1);
  assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[attestor.toBase58(), true, false], [pdas.config().toBase58(), false, false], [pdas.provider(provider).toBase58(), false, true]]);
});

test("score leaf file: canonical, independent of leaf order; account decoders read the program layout", () => {
  const leaf = (h: string, score: number) => ({ kind: "score" as const, id: h, at: 0, epoch: 5, root: "ab".repeat(32), leaf: { provider: "p", manifestRoot: "m", epoch: 5, scoreBps: score, rBps: 0, vBps: 0, lBps: 0, tBps: 0, n: 1 }, bytes: "00", hash: h, proof: [], gate: "ok" as const });
  const a = scoreLeafFile({ epoch: 5, root: "ab".repeat(32), leaves: [leaf("01", 1), leaf("02", 2)] });
  const b = scoreLeafFile({ epoch: 5, root: "ab".repeat(32), leaves: [leaf("02", 2), leaf("01", 1)] });
  assert.equal(a.hash, b.hash);
  assert.equal(JSON.parse(a.text).schema, "cusp.scores/1");
  const anchor = Buffer.alloc(8 + 1 + 8 + 64);
  anchor[8] = 2;
  anchor.writeBigUInt64LE(20810n, 9);
  anchor.fill(0xaa, 17, 49);
  assert.deepEqual(decodeAnchor(anchor), { kind: 2, epoch: 20810, root: "aa".repeat(32), leavesHash: "00".repeat(32) });
  const stats = Buffer.alloc(8 + 64 + 14 + 16 + 4 + 1);
  stats.writeUInt16LE(9576, 72);
  stats.writeBigUInt64LE(20810n, 86);
  stats.writeUInt32LE(3, 102);
  assert.deepEqual(decodeStats(stats), { scoreBps: 9576, epoch: 20810, updates: 3 });
});
