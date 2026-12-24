import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { leafProves, mirroredScores, SCORE_TAG, scoreFeedback, type MirroredLeaf } from "../src/agent-registry/score";

const vectors = JSON.parse(readFileSync(new URL("../../verifier/test/score-vectors.json", import.meta.url), "utf8")) as { scoreTree: { root: string; leaves: MirroredLeaf[]; forged: MirroredLeaf & { valid: boolean } } };

test("every shared score leaf proves against the root; a forged one does not", () => {
  for (const l of vectors.scoreTree.leaves) assert.ok(leafProves(l, vectors.scoreTree.root));
  assert.ok(!leafProves(vectors.scoreTree.forged, vectors.scoreTree.root));
});

test("a score becomes cusp.score.v1 feedback committing to the leaf hash", () => {
  const l = vectors.scoreTree.leaves[0]!;
  const p = scoreFeedback(l, "https://api.cusp.market/v1");
  assert.equal(p.tag1, SCORE_TAG);
  assert.equal(p.tag2, `e${l.leaf.epoch}`);
  assert.equal(p.value, BigInt(l.leaf.scoreBps));
  assert.equal(p.valueDecimals, 2);
  assert.equal(p.score, Math.round(l.leaf.scoreBps / 100));
  assert.equal(Buffer.from(p.feedbackFileHash).toString("hex"), l.hash);
  assert.equal(p.feedbackUri, `cusp:score:${l.leaf.epoch}:${l.hash}`);
  assert.throws(() => scoreFeedback({ ...l, leaf: { ...l.leaf, scoreBps: 10_001 } }, "x"));
});

test("read back: only CUSP attestors' unrevoked score feedback counts, newest epoch first", () => {
  const base = { kind: "feedback" as const, asset: "A", feedbackIndex: 0n, slot: 1n, valueDecimals: 2, score: 90, sealHash: "", atomEnabled: true, newTrustTier: 0, newQualityScore: 0, newConfidence: 0, newFeedbackCount: 0n, endpoint: "", feedbackUri: "" };
  const events = [
    { ...base, client: "att", feedbackIndex: 0n, value: 9000n, tag1: SCORE_TAG, tag2: "e20440", feedbackFileHash: "aa" },
    { ...base, client: "att", feedbackIndex: 1n, value: 9100n, tag1: SCORE_TAG, tag2: "e20441", feedbackFileHash: "bb" },
    { ...base, client: "att", feedbackIndex: 2n, value: 100n, tag1: SCORE_TAG, tag2: "e20442", feedbackFileHash: "cc" },
    { ...base, client: "someone", feedbackIndex: 0n, value: 10000n, tag1: SCORE_TAG, tag2: "e20443", feedbackFileHash: "dd" },
    { kind: "revoked" as const, asset: "A", client: "att", feedbackIndex: 2n, sealHash: "", slot: 2n },
  ];
  const got = mirroredScores(events as never, "A", ["att"]);
  assert.deepEqual(got.map((g) => [g.epoch, g.scoreBps]), [[20441, 9100], [20440, 9000]]);
});
