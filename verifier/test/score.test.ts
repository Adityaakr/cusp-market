import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { buildTree, fromHex, hashLeaf, proofFor, sha256, toHex, verifyProof } from "../src/merkle";
import { encodeScoreLeaf, encodeUsageLeaf, encodeReceiptLeaf } from "../src/leaves";
import { computeScore, scoreFromComponents, toBps, wilsonLower, type ScoreInputs } from "../src/score/score";
import { gateFor } from "../src/score/probation";
import { decayWeight, leafOf, percentile, scoreEpoch, windowCounts, type Outcome } from "../src/score/window";

const vectors = JSON.parse(readFileSync(new URL("./score-vectors.json", import.meta.url), "utf8"));

test("the prior alone gives LB = 0.541, as the design states", () => {
  assert.equal(wilsonLower(0, 0).toFixed(3), "0.541");
});

test("every shared score vector reproduces exactly from its inputs", () => {
  for (const v of vectors.score) {
    const c = computeScore(v.inputs as ScoreInputs);
    for (const k of ["R", "V", "L", "T", "r", "v", "G", "scoreBps"] as const) assert.equal(c[k], v.expected[k], `${v.name}.${k}`);
    assert.deepEqual([toBps(c.r), toBps(c.v), toBps(c.L), toBps(c.T)], [v.expected.rBps, v.expected.vBps, v.expected.lBps, v.expected.tBps], v.name);
  }
});

test("rows the formula alone determines match the design's table", () => {
  const byName = Object.fromEntries(vectors.score.map((v: { name: string }) => [v.name, v]));
  assert.equal(byName["newcomer-no-data"].expected.scoreBps, 126);
  // Any V at or under the 0.90 floor caps the score at 10000 * 0.01^0.4 = 1585, however fast or reliable.
  assert.equal(scoreFromComponents(1, 0.9, 1, 1, 1).scoreBps, 1585);
  assert.equal(scoreFromComponents(0.8, 0.9, 1, 1, 1).scoreBps, 251);
});

test("wash traffic cannot lift the score above what canaries show", () => {
  const base = vectors.score.find((v: { name: string }) => v.name === "wash-traffic").inputs as ScoreInputs;
  const more = { ...base, organic: { ok: base.organic.ok * 100, n: base.organic.n * 100 } };
  assert.equal(computeScore(more).scoreBps, computeScore(base).scoreBps);
});

test("score leaf vectors: bytes, hashes, root and proofs; a forged leaf is refused", () => {
  const st = vectors.scoreTree;
  const root = fromHex(st.root);
  for (const l of st.leaves) {
    const bytes = encodeScoreLeaf(l.leaf);
    assert.equal(toHex(bytes), l.bytes);
    assert.equal(bytes.length, "cusp.score.v1".length + 32 + 32 + 8 + 2 * 5 + 4);
    assert.equal(toHex(hashLeaf(bytes)), l.hash);
    assert.ok(verifyProof(root, hashLeaf(bytes), l.proof.map(fromHex)));
  }
  assert.equal(st.forged.valid, false);
  assert.ok(!verifyProof(root, fromHex(st.forged.hash), st.forged.proof.map(fromHex)));
  for (const l of vectors.usageTree.leaves) assert.equal(toHex(encodeUsageLeaf({ ...l.leaf, amountMicro: BigInt(l.leaf.amountMicro) })), l.bytes);
  assert.equal(toHex(encodeReceiptLeaf(vectors.receiptLeaf.receiptHash)), vectors.receiptLeaf.bytes);
});

test("Merkle trees of 1 to 17 leaves: every proof verifies, a wrong leaf never does", () => {
  for (let n = 1; n <= 17; n++) {
    const leaves = Array.from({ length: n }, (_, i) => hashLeaf(sha256(new TextEncoder().encode(`leaf ${i}`))));
    const tree = buildTree(leaves);
    if (n === 1) assert.equal(toHex(tree.root), toHex(leaves[0]));
    for (const l of leaves) assert.ok(verifyProof(tree.root, l, proofFor(tree, l)), `n=${n}`);
    assert.ok(!verifyProof(tree.root, hashLeaf(new Uint8Array([9])), proofFor(tree, leaves[0])));
  }
});

const o = (p: Partial<Outcome>): Outcome => ({ epoch: 100, provider: "P", manifestRoot: "m", kind: "organic", buyer: "b", spentMicro: 200_000n, ok: true, usageOk: true, ttftMs: 100, tps: 50, ...p });

test("window: days decay by half each week, older than 14 days drop out", () => {
  const c = windowCounts([o({ epoch: 100 }), o({ epoch: 93 }), o({ epoch: 86 })], 100);
  assert.ok(Math.abs(c.usage.n - (1 + 0.5)) < 1e-12);
  assert.equal(decayWeight(7), 0.5);
});

test("window: a buyer counts for at most 10% of organic, dust buyers not at all", () => {
  const out: Outcome[] = [];
  for (let i = 0; i < 9; i++) out.push(o({ buyer: `small${i}` }));
  for (let i = 0; i < 91; i++) out.push(o({ buyer: "whale", ok: true }));
  out.push(o({ buyer: "dust", spentMicro: 10n, ok: false }));
  const c = windowCounts(out, 100);
  // total 100 (dust dropped), cap 10: whale contributes 10, the nine small buyers 1 each.
  assert.equal(c.organic.n, 19);
  assert.equal(c.organic.ok, 19);
});

test("scoreEpoch compares latency and goodput per dollar with the model's median provider", () => {
  const out: Outcome[] = [];
  // A, B, D answer well at rising prices; C is as cheap as A but decodes below the SLO, so none of its answers is good.
  for (const [p, ttft, tps, spent] of [["A", 100, 60, 1000n], ["B", 200, 40, 2000n], ["C", 400, 5, 1000n], ["D", 200, 40, 4000n]] as const) {
    for (let i = 0; i < 20; i++) out.push(o({ provider: p, kind: "canary", buyer: null, canaryPass: true, ttftMs: ttft, tps, spentMicro: spent }));
  }
  const s = Object.fromEntries(scoreEpoch(out, 100, () => "ok").map((e) => [e.provider, e]));
  assert.equal(s.A.L, 1);
  assert.equal(s.C.L, 0.5);
  const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9 * Math.max(1, b), `${a} vs ${b}`);
  near(s.A.counts.goodputPerUsd, 1000);
  assert.equal(s.C.counts.goodputPerUsd, 0);
  // Median goodput/$ of [1000, 500, 0, 250] is 375.
  assert.equal(s.B.T, 1);
  near(s.D.T, 250 / 375);
  assert.equal(s.C.T, 0);
  assert.ok(s.C.scoreBps < s.D.scoreBps && s.D.scoreBps < s.A.scoreBps);
  assert.equal(leafOf(s.C).lBps, 5000);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
});

test("gate: fault for 30 days, probation until 7 days, 1,000 organic and 5 buyers", () => {
  const h = { firstSeenEpoch: 100, organicAttempts: 1000, distinctBuyers: 5, lastFaultEpoch: null, probationEndedEpoch: null };
  assert.equal(gateFor(h, 106), "probation");
  assert.equal(gateFor(h, 107), "ok");
  assert.equal(gateFor({ ...h, distinctBuyers: 4 }, 120), "probation");
  assert.equal(gateFor({ ...h, lastFaultEpoch: 110 }, 139), "fault");
  assert.equal(gateFor({ ...h, lastFaultEpoch: 110 }, 140), "ok");
  assert.equal(gateFor(undefined, 0), "probation");
});
