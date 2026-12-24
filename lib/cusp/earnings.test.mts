import assert from "node:assert/strict";
import { test } from "node:test";
import { earnedWhere, earnings, lowestOffer, tokens, usdc } from "./earnings.ts";

test("earnings are tokens times the posted price, with nothing taken off", () => {
  const e = earnings({ tokensIn: 20e6, tokensOut: 5e6, priceIn: 0.05, priceOut: 0.2 });
  assert.equal(e.input, 1);
  assert.equal(e.output, 1);
  assert.equal(e.day, 2);
  assert.equal(e.month, 60);
  assert.equal(Math.round(e.outputPerSecond), 58);
});

test("a rented machine's cost comes off the 30-day figure and can take it below zero", () => {
  const e = earnings({ tokensIn: 20e6, tokensOut: 5e6, priceIn: 0.05, priceOut: 0.2, costPerHour: 0.5 });
  assert.equal(e.cost, 12);
  assert.equal(e.month, -300);
  assert.equal(usdc(e.month), "−300.00");
});

test("empty, negative and non-numeric inputs count as zero", () => {
  const e = earnings({ tokensIn: Number.NaN, tokensOut: -1, priceIn: 1, priceOut: 1, costPerHour: Number.NaN });
  assert.deepEqual([e.day, e.cost, e.month], [0, 0, 0]);
});

test("figures read short", () => {
  assert.deepEqual([100_000, 5e6, 1e9].map(tokens), ["100K", "5M", "1B"]);
  assert.deepEqual([0, 0.005, 1234.5].map(usdc), ["0.00", "0.0050", "1,234.50"]);
});

test("the lowest live offer skips endpoints with no offer on chain", () => {
  const o = [
    { model: "a", providerIn: 0.1, providerOut: 0.3 },
    { model: "a", providerIn: 0.05, providerOut: 0.2 },
    { model: "a", providerIn: null, providerOut: null },
    { model: "b", providerIn: null, providerOut: null },
  ];
  assert.equal(lowestOffer(o, "a")?.providerOut, 0.2);
  assert.equal(lowestOffer(o, "b"), null);
});

test("earnings are said to be on the payment channel only when a voucher covers them", () => {
  assert.equal(earnedWhere({ unvouchered_micro: "0", channel: "XrA49eaRTcgrAG2Gwam5NiwxrjZ754Skyq3YUZWgwSA" }, true), "Credited to your payment channel");
  assert.equal(earnedWhere({ unvouchered_micro: "12", channel: "XrA49eaRTcgrAG2Gwam5NiwxrjZ754Skyq3YUZWgwSA" }, true), "Partly waiting for CUSP to top up your payment channel");
  assert.equal(earnedWhere({ unvouchered_micro: "182", channel: null }, false), "Owed; waiting for CUSP to open its payment channel");
  assert.equal(earnedWhere(null, true), "Owed to you for checked answers");
});
