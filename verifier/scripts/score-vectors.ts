/**
 * Writes test/score-vectors.json: the score and leaf vectors shared with the program's tests (docs/spec.md section 9).
 *
 *   npx tsx scripts/score-vectors.ts [--check]
 *
 * With --check it recomputes everything and exits non-zero if the committed file differs.
 *
 * Score scenarios are the worked examples of the design (report section 3.6, appendix F 2.4) with explicit inputs:
 * steady daily counts over the full 14-day window, so each weighted count is the daily count times
 * W = sum_{a=0..13} 2^(-a/7). The design's table was computed from rounded component values; `reportBps` records it
 * next to the exact result.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { encodeBase58 } from "@cusp/sdk/base58";

import { buildTree, hashLeaf, proofFor, sha256, toHex, verifyProof } from "../src/merkle";
import { encodeReceiptLeaf, encodeScoreLeaf, encodeUsageLeaf, type ScoreLeaf } from "../src/leaves";
import { computeScore, toBps, type Gate, type ScoreInputs } from "../src/score/score";
import { decayWeight, WINDOW_DAYS } from "../src/score/window";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "../test/score-vectors.json");

const W = Array.from({ length: WINDOW_DAYS }, (_, a) => decayWeight(a)).reduce((x, y) => x + y, 0);

interface Daily {
  organic: number;
  organicOk: number;
  canary: number;
  canaryOk: number;
  canaryPass: number;
  /** Share of all requests (organic plus canary) with no usage over-report. */
  usageOkShare: number;
  /** Days of history in the window (1 to 14), counted from the scored day backwards. */
  days?: number;
  p90TtftMs?: number | null;
  modelMedianP90TtftMs?: number | null;
  goodputPerUsd?: number | null;
  modelMedianGoodputPerUsd?: number | null;
  gate: Gate;
}

function inputsOf(d: Daily): ScoreInputs {
  const w = d.days ? Array.from({ length: d.days }, (_, a) => decayWeight(a)).reduce((x, y) => x + y, 0) : W;
  const all = (d.organic + d.canary) * w;
  return {
    organic: { ok: d.organicOk * w, n: d.organic * w },
    canary: { ok: d.canaryOk * w, pass: d.canaryPass * w, n: d.canary * w },
    usage: { ok: all * d.usageOkShare, n: all },
    p90TtftMs: d.p90TtftMs ?? null,
    modelMedianP90TtftMs: d.modelMedianP90TtftMs ?? null,
    goodputPerUsd: d.goodputPerUsd ?? null,
    modelMedianGoodputPerUsd: d.modelMedianGoodputPerUsd ?? null,
    gate: d.gate,
  };
}

const scenarios: { name: string; description: string; reportBps?: number; daily: Daily }[] = [
  {
    name: "healthy",
    description: "99.5% organic (1,000 a day), 99% of 200 canaries a day, usage 99.9%, at the median speed",
    reportBps: 9572,
    daily: { organic: 1000, organicOk: 995, canary: 200, canaryOk: 198, canaryPass: 198, usageOkShare: 0.999, gate: "ok" },
  },
  {
    name: "healthy-slower",
    description: "99% organic, 98% canaries, L = 0.8, T = 0.9",
    reportBps: 8504,
    daily: { organic: 1000, organicOk: 990, canary: 200, canaryOk: 196, canaryPass: 196, usageOkShare: 0.999, p90TtftMs: 1000, modelMedianP90TtftMs: 800, goodputPerUsd: 900, modelMedianGoodputPerUsd: 1000, gate: "ok" },
  },
  {
    name: "fails-10pct-canaries",
    description: "organic looks 99.5%, but 10% of canaries fail",
    reportBps: 1153,
    daily: { organic: 1000, organicOk: 995, canary: 200, canaryOk: 180, canaryPass: 180, usageOkShare: 0.999, gate: "ok" },
  },
  {
    name: "wash-traffic",
    description: "99.9% on 100k organic requests a day (self-paid), canaries at 95%: the canary arm caps it",
    reportBps: 6311,
    daily: { organic: 100_000, organicOk: 99_900, canary: 200, canaryOk: 190, canaryPass: 190, usageOkShare: 0.999, gate: "ok" },
  },
  {
    name: "probable-substitution",
    description: "60% of canaries pass the reference band",
    reportBps: 251,
    daily: { organic: 1000, organicOk: 995, canary: 200, canaryOk: 200, canaryPass: 120, usageOkShare: 0.999, gate: "ok" },
  },
  {
    name: "usage-over-report-3pct",
    description: "healthy, but 3% of responses over-report usage (billing uses the recount anyway)",
    reportBps: 8758,
    daily: { organic: 1000, organicOk: 995, canary: 200, canaryOk: 198, canaryPass: 198, usageOkShare: 0.97, gate: "ok" },
  },
  {
    name: "newcomer-day-1",
    description: "one day of history: 200 canaries at 99%, 50 organic all ok, on probation",
    reportBps: 1148,
    daily: { organic: 50, organicOk: 50, canary: 200, canaryOk: 198, canaryPass: 198, usageOkShare: 1, days: 1, gate: "probation" },
  },
  {
    name: "newcomer-no-data",
    description: "no traffic at all, on probation",
    reportBps: 126,
    daily: { organic: 0, organicOk: 0, canary: 0, canaryOk: 0, canaryPass: 0, usageOkShare: 1, days: 1, gate: "probation" },
  },
  {
    name: "upheld-fault",
    description: "healthy numbers, but an upheld fault in the last 30 days",
    daily: { organic: 1000, organicOk: 995, canary: 200, canaryOk: 198, canaryPass: 198, usageOkShare: 0.999, gate: "fault" },
  },
  {
    name: "fast-but-unverified",
    description: "twice the model's speed cannot buy back failing canaries (70% pass)",
    daily: { organic: 1000, organicOk: 999, canary: 200, canaryOk: 200, canaryPass: 140, usageOkShare: 1, p90TtftMs: 200, modelMedianP90TtftMs: 400, goodputPerUsd: 2000, modelMedianGoodputPerUsd: 1000, gate: "ok" },
  },
  {
    name: "slow-but-correct",
    description: "every check passes, but p90 TTFT is 4x the model median and decode is a quarter of it",
    daily: { organic: 1000, organicOk: 1000, canary: 200, canaryOk: 200, canaryPass: 200, usageOkShare: 1, p90TtftMs: 4000, modelMedianP90TtftMs: 1000, goodputPerUsd: 250, modelMedianGoodputPerUsd: 1000, gate: "ok" },
  },
];

function scoreVectors() {
  return scenarios.map((s) => {
    const inputs = inputsOf(s.daily);
    const c = computeScore(inputs);
    return {
      name: s.name,
      description: s.description,
      ...(s.reportBps !== undefined ? { reportBps: s.reportBps } : {}),
      // p50Tps and modelMedianP50Tps repeat the goodput values under the pre-goodput names, for readers not yet renamed
      // (protocol/programs/cusp/tests/vectors.rs); T is the same ratio either way.
      inputs: { ...inputs, p50Tps: inputs.goodputPerUsd, modelMedianP50Tps: inputs.modelMedianGoodputPerUsd },
      expected: { R: c.R, V: c.V, L: c.L, T: c.T, r: c.r, v: c.v, G: c.G, scoreBps: c.scoreBps, rBps: toBps(c.r), vBps: toBps(c.v), lBps: toBps(c.L), tBps: toBps(c.T) },
    };
  });
}

/** Deterministic provider keys: ed25519 public keys of sha256("cusp.vector.provider.<i>"). */
const providerKey = (i: number) => encodeBase58(ed25519.getPublicKey(sha256(new TextEncoder().encode(`cusp.vector.provider.${i}`))));
const manifestRoot = (name: string) => toHex(sha256(new TextEncoder().encode(`cusp.vector.manifest.${name}`)));

function leafVectors() {
  const epoch = 20_811; // 2026-12-24
  const sv = scoreVectors();
  const leaves: ScoreLeaf[] = sv.slice(0, 5).map((v, i) => ({
    provider: providerKey(i % 3),
    manifestRoot: manifestRoot(i < 3 ? "qwen/qwen3-8b" : "openai/gpt-oss-20b"),
    epoch,
    scoreBps: v.expected.scoreBps,
    rBps: v.expected.rBps,
    vBps: v.expected.vBps,
    lBps: v.expected.lBps,
    tBps: v.expected.tBps,
    n: Math.round(v.inputs.usage.n),
  }));
  const encoded = leaves.map((l) => ({ leaf: l, bytes: encodeScoreLeaf(l) }));
  const tree = buildTree(encoded.map((e) => hashLeaf(e.bytes)));
  const score = {
    root: toHex(tree.root),
    leaves: encoded.map((e) => {
      const h = hashLeaf(e.bytes);
      const proof = proofFor(tree, h);
      if (!verifyProof(tree.root, h, proof)) throw new Error("proof self-check failed");
      return { leaf: e.leaf, bytes: toHex(e.bytes), hash: toHex(h), proof: proof.map(toHex) };
    }),
    forged: (() => {
      // The first leaf with its score raised by one basis point: same proof, must be refused.
      const f = { ...leaves[0], scoreBps: leaves[0].scoreBps + 1 };
      const h = hashLeaf(encodeScoreLeaf(f));
      return { leaf: f, bytes: toHex(encodeScoreLeaf(f)), hash: toHex(h), proof: proofFor(tree, hashLeaf(encoded[0].bytes)).map(toHex), valid: verifyProof(tree.root, h, proofFor(tree, hashLeaf(encoded[0].bytes))) };
    })(),
  };
  const usageLeaves = [
    { manifestRoot: manifestRoot("qwen/qwen3-8b"), epoch, amountMicro: 1_234_567n },
    { manifestRoot: manifestRoot("openai/gpt-oss-20b"), epoch, amountMicro: 89n },
    { manifestRoot: manifestRoot("google/gemma-4-26b-a4b-it"), epoch, amountMicro: 0n },
  ];
  const usageTree = buildTree(usageLeaves.map((l) => hashLeaf(encodeUsageLeaf(l))));
  const usage = {
    root: toHex(usageTree.root),
    leaves: usageLeaves.map((l) => {
      const b = encodeUsageLeaf(l);
      return { leaf: { ...l, amountMicro: l.amountMicro.toString() }, bytes: toHex(b), hash: toHex(hashLeaf(b)), proof: proofFor(usageTree, hashLeaf(b)).map(toHex) };
    }),
  };
  const rh = toHex(sha256(new TextEncoder().encode("cusp.vector.receipt.0")));
  const receipt = { receiptHash: rh, bytes: toHex(encodeReceiptLeaf(rh)), hash: toHex(hashLeaf(encodeReceiptLeaf(rh))) };
  return { scoreTree: score, usageTree: usage, receiptLeaf: receipt };
}

function build() {
  return {
    about:
      "CUSP score v1 and evidence-leaf vectors (docs/spec.md sections 8 and 9). Generated by verifier/scripts/score-vectors.ts; shared with protocol tests. Floats are IEEE-754 doubles printed by JavaScript (shortest round-trip form).",
    constants: { wilsonZ: 1.645, prior: { successes: 8, trials: 10 }, windowDays: WINDOW_DAYS, halfLifeDays: 7, windowWeightSum: W, bands: { r: [0.8, 0.19], v: [0.9, 0.09] }, exponents: { r: 0.4, v: 0.4, L: 0.1, T: 0.1 }, floor: 0.01, gate: { ok: 1, probation: 0.5, fault: 0 } },
    score: scoreVectors(),
    ...leafVectors(),
  };
}

const json = JSON.stringify(build(), null, 2) + "\n";
if (process.argv.includes("--check")) {
  const cur = readFileSync(OUT, "utf8");
  if (cur !== json) {
    console.error(`${OUT} is stale: run npx tsx scripts/score-vectors.ts`);
    process.exit(1);
  }
  console.log("score vectors up to date");
} else {
  writeFileSync(OUT, json);
  console.log(`wrote ${OUT}`);
}
