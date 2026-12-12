import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyFailure,
  CompletionStats,
  DEFAULT_MANIFEST,
  generationTimeoutMs,
  graceStatus,
  InflightLocks,
  kindForStatus,
  manifestFor,
  Meter,
  MissLimiter,
  missTokens,
  NonceCache,
  STUB_MANIFEST,
  ThroughputTracker,
  validateChat,
} from "../src/policy";
import { promptTokens } from "../src/shared/stub-llm";

const MODEL = "cusp-stub/llama-3.1-8b-instruct";
const msg = (content: string) => [{ role: "user", content }];

// ---------------------------------------------------------------- G-2: validation before routing

test("a valid request is normalized: buyer identity (user) is dropped, the reservation uses the gateway's count", () => {
  const v = validateChat({ model: MODEL, messages: msg("hello there"), max_tokens: 100, user: "alice@example.com", stream: false }, STUB_MANIFEST);
  assert.ok(v.ok);
  assert.deepEqual(v.body, { model: MODEL, messages: msg("hello there"), max_tokens: 100 });
  assert.equal(v.promptTokens, promptTokens(msg("hello there")));
  assert.equal(v.maxTokens, 100);
});

test("bad requests are refused before routing (they can never become misses)", () => {
  const bad: [unknown, string][] = [
    [{ model: MODEL, messages: msg("x"), max_tokens: 5_000 }, "max_tokens"],
    [{ model: MODEL, messages: msg("x"), max_tokens: 0 }, "max_tokens"],
    [{ model: MODEL, messages: [] }, "messages"],
    [{ model: MODEL, messages: [{ role: "user", content: [{ type: "text", text: "x" }] }] }, "messages"],
    [{ model: MODEL, messages: [{ role: "user", content: "x", name: "alice" }] }, "messages"],
    [{ model: MODEL, messages: [{ role: "robot", content: "x" }] }, "messages"],
    [{ model: MODEL, messages: msg("x"), temperature: 3 }, "temperature"],
    [{ model: MODEL, messages: msg("x"), stream: true }, "stream"],
    [{ model: MODEL, messages: msg("x"), tools: [] }, "tools"],
    [{ model: MODEL, messages: msg("word ".repeat(8_000)), max_tokens: 1_000 }, "messages"],
  ];
  for (const [body, param] of bad) {
    const v = validateChat(body, STUB_MANIFEST);
    assert.equal(v.ok, false, JSON.stringify(body).slice(0, 80));
    if (!v.ok) assert.equal(v.param, param);
  }
});

test("models without a manifest get conservative limits and no tokenizer", () => {
  assert.equal(manifestFor(MODEL), STUB_MANIFEST);
  assert.equal(manifestFor("meta-llama/llama-3.3-70b-instruct"), DEFAULT_MANIFEST);
  assert.equal(DEFAULT_MANIFEST.tokenizer, null);
  const v = validateChat({ model: "x", messages: msg("a".repeat(400)) }, DEFAULT_MANIFEST);
  assert.ok(v.ok && v.promptTokens === 100 && v.maxTokens === DEFAULT_MANIFEST.defaultMaxTokens);
});

// ---------------------------------------------------------------- G-2: taxonomy and sizing

test("failure taxonomy: only provider faults are misses", () => {
  assert.deepEqual(
    (["unreachable", "timeout", "server_error", "capacity_within_floor"] as const).map((k) => classifyFailure(k).miss),
    [true, true, true, true],
  );
  assert.equal(classifyFailure("capacity_above_floor").miss, false);
  assert.equal(classifyFailure("capacity_above_floor").uptimeFailure, false);
  const rejected = classifyFailure("provider_rejected");
  assert.equal(rejected.miss, false);
  assert.equal(rejected.heldForReplay, true);
  const receipt = classifyFailure("receipt_invalid");
  assert.equal(receipt.miss, false);
  assert.equal(receipt.attestation, true);
  assert.equal(kindForStatus(400, true), "provider_rejected");
  assert.equal(kindForStatus(413, true), "provider_rejected");
  assert.equal(kindForStatus(503, false), "server_error");
  assert.equal(kindForStatus(429, true), "capacity_within_floor");
  assert.equal(kindForStatus(429, false), "capacity_above_floor");
});

test("a miss is sized at prompt plus the smaller of max_tokens and the median completion, within the channel", () => {
  assert.equal(missTokens(20, 900, 128, 10_000n), 148n);
  assert.equal(missTokens(20, 50, 128, 10_000n), 70n);
  assert.equal(missTokens(20, 900, 128, 100n), 100n);
  assert.equal(missTokens(20, 900, 128, 0n), 0n);
});

test("the median completion is observed once there are enough samples", () => {
  const s = new CompletionStats(200, 5);
  for (const n of [10, 20, 30, 40]) s.add(MODEL, n);
  assert.equal(s.p50(MODEL, 128), 128);
  s.add(MODEL, 50);
  assert.equal(s.p50(MODEL, 128), 30);
});

test("misses per channel are capped per hour; the cap rolls", () => {
  const l = new MissLimiter(5, 3_600_000);
  const t = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal(l.allow("ch", t + i), true);
  assert.equal(l.allow("ch", t + 10), false);
  assert.equal(l.allow("other", t + 10), true);
  assert.equal(l.allow("ch", t + 3_600_001), true);
});

test("a 429 is within the floor until the block served minTpm tokens in the last minute", () => {
  const tr = new ThroughputTracker();
  const t = 5_000_000;
  tr.add("blk", 15_000, t);
  assert.equal(tr.withinFloor("blk", 20_000n, t + 1), true);
  tr.add("blk", 6_000, t + 2);
  assert.equal(tr.withinFloor("blk", 20_000n, t + 3), false);
  assert.equal(tr.withinFloor("blk", 20_000n, t + 61_000), true);
});

// ---------------------------------------------------------------- G-3: deadlines

test("a 1,000-token answer at 40 tok/s (25 s) fits the deadline; the old fixed 15 s did not", () => {
  const ms = generationTimeoutMs(20, 1_000, STUB_MANIFEST);
  assert.ok(ms > 25_000, `${ms}`);
  assert.ok(ms <= 10_000 + 10 + (1_000 / STUB_MANIFEST.decodeTps) * 1000 * 1.25);
  assert.equal(generationTimeoutMs(0, 1_000_000, STUB_MANIFEST), 600_000);
});

// ---------------------------------------------------------------- G-4: metering

test("billing takes the lower count; inflation above max(1%, 32) is flagged", () => {
  const m = new Meter();
  const honest = m.meter("p", 1_010, 1_000);
  assert.equal(honest.billed, 1_000);
  assert.equal(honest.flagged, false);
  const inflated = m.meter("p", 1_250, 1_000);
  assert.equal(inflated.billed, 1_000);
  assert.equal(inflated.flagged, true);
  // 1% of 10,000 is 100: a 90-token template difference is tolerated, 150 is not.
  assert.equal(new Meter().meter("q", 10_090, 10_000).flagged, false);
  assert.equal(new Meter().meter("q", 10_150, 10_000).flagged, true);
  // A provider that under-counts is billed its own lower count.
  assert.equal(new Meter().meter("r", 900, 1_000).billed, 900);
});

test("a provider's steady template bias is learned, its inflation never is", () => {
  const m = new Meter();
  for (let i = 0; i < 20; i++) assert.equal(m.meter("p", 220, 200).flagged, false);
  assert.equal(m.baseline("p"), 20);
  // Measured from the baseline: 30 tokens past it passes, 80 past it is flagged.
  assert.equal(m.meter("p", 250, 200).flagged, false);
  assert.equal(m.meter("p", 300, 200).flagged, true);
  for (let i = 0; i < 50; i++) m.meter("p", 600, 200);
  assert.equal(m.baseline("p"), 20, "flagged samples do not move the baseline");
  assert.equal(m.meter("p", 600, 200).flagged, true);
});

test("without a tokenizer the provider's count is billed and nothing is flagged", () => {
  const r = new Meter().meter("p", 500, null);
  assert.deepEqual([r.billed, r.flagged, r.deviation], [500, false, null]);
});

// ---------------------------------------------------------------- G-7 and G-1

test("one request in flight per channel", () => {
  const l = new InflightLocks();
  assert.equal(l.tryAcquire("a"), true);
  assert.equal(l.tryAcquire("a"), false);
  assert.equal(l.tryAcquire("b"), true);
  l.release("a");
  assert.equal(l.tryAcquire("a"), true);
});

test("a request nonce is accepted once per signer inside its window", () => {
  const c = new NonceCache(1_000);
  assert.equal(c.claim("s", "n1", 0), true);
  assert.equal(c.claim("s", "n1", 500), false);
  assert.equal(c.claim("t", "n1", 500), true);
  assert.equal(c.claim("s", "n1", 1_001), true);
});

// ---------------------------------------------------------------- G-8

test("grace status warns 24 h (or half a short grace) before the end, then reports it over", () => {
  const g = { windowEnd: 1_000, settleGraceSecs: 72 * 3_600 };
  const end = 1_000 + 72 * 3_600;
  assert.equal(graceStatus(g, 1_000), "open");
  assert.equal(graceStatus(g, end - 86_400), "near_end");
  assert.equal(graceStatus(g, end + 1), "over");
  assert.equal(graceStatus({ windowEnd: 0, settleGraceSecs: 10 }, 5), "near_end");
});
