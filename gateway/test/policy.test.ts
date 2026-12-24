import assert from "node:assert/strict";
import { test } from "node:test";

import { generationTimeoutMs, InflightLocks, MAX_GENERATION_MS, NonceCache } from "../src/policy";

const RATES = { prefillTps: 2_000, decodeTps: 40 };

test("a 1,000-token answer at 40 tok/s (25 s) fits the deadline, and the deadline is capped", () => {
  const ms = generationTimeoutMs(20, 1_000, RATES);
  assert.ok(ms > 25_000, `${ms}`);
  assert.ok(ms <= 10_000 + 10 + (1_000 / RATES.decodeTps) * 1000 * 1.25);
  assert.equal(generationTimeoutMs(0, 1_000_000, RATES), MAX_GENERATION_MS);
});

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
