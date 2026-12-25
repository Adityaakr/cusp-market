import assert from "node:assert/strict";
import { test } from "node:test";
import { agoTime, anchorPeriod, credits, dateTime, microCredits, microUsdc, relTime } from "./format.ts";

test("a credit balance is never rounded, so a small spend shows", () => {
  // 5 USDC topped up, then two playground requests billed 17 and 112 micro-USDC.
  assert.equal(microCredits("4999871"), "4.999871 USDC");
  assert.notEqual(microCredits("4999871"), microCredits("5000000"));
  assert.equal(microUsdc("4999871"), "5.00 USDC", "the general formatter rounds: why balances need their own");
});

test("a credit balance drops trailing zeros down to two decimals", () => {
  assert.deepEqual(["5000000", "12500000", "1234567890", "0", "82", "4999800"].map((v) => microCredits(v, { unit: false })), ["5.00", "12.50", "1,234.56789", "0.00", "0.000082", "4.9998"]);
});

test("an animated balance in USDC lands on the exact micro-USDC", () => {
  assert.equal(credits(4.999871, { unit: false }), "4.999871");
  assert.equal(credits(0.1 + 0.2, { unit: false }), "0.30");
});

test("a daily anchor shows its day, not its day number read as an hour", () => {
  const at = Date.UTC(2026, 11, 24);
  assert.equal(anchorPeriod("usage", at / 86_400_000), "Dec 24, whole day UTC");
  assert.equal(anchorPeriod("score", at / 86_400_000), "Dec 24, whole day UTC");
  assert.equal(anchorPeriod("receipts", at / 3_600_000), dateTime(at));
});

test("something that happened never reads as still to come, even when the server's clock is ahead", () => {
  assert.deepEqual([0, 900, -900, -120_000].map((d) => agoTime(1e12 + d, 1e12)), ["just now", "just now", "just now", "2m ago"]);
  assert.equal(relTime(1e12 + 120_000, 1e12), "in 2m");
});
