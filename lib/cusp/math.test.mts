/**
 * Checks the market arithmetic against the product doc's worked example.
 * Run: npm run test:cusp
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cuspScore,
  clearAuction,
  deliveryState,
  discount,
  resaleProceeds,
  round6,
  saleBreakdown,
  slash,
  valueOf,
} from "./math.ts";

const M = 1_000_000;

test("worked example: sale of 1,000M tokens at $0.30", () => {
  const sale = saleBreakdown(1000 * M, 0.3, 0.2);
  assert.equal(sale.proceeds, 300);
  assert.equal(sale.bond, 60);
  assert.equal(sale.advance, 90);
  assert.equal(sale.escrow, 210);
  assert.equal(sale.fee, 15);
  assert.equal(sale.providerNet, 285);
  assert.equal(round6(discount(0.3, 0.4)), 0.25);
});

test("worked example: full delivery nets the provider $285", () => {
  const d = deliveryState(1000 * M, 0.3, 1000 * M);
  assert.equal(d.escrowReleased, 210);
  assert.equal(d.escrowRemaining, 0);
  assert.equal(d.providerReceived, 285);
});

test("worked example: buyer A resells 150M at $0.33", () => {
  const paid = valueOf(600 * M, 0.3);
  assert.equal(paid, 180);
  const resale = resaleProceeds(150 * M, 0.33);
  assert.equal(resale.net, 49.005);
  const netCost = round6(paid - resale.net);
  assert.equal(netCost, 130.995);
  const perMUsed = netCost / 450;
  assert.equal(Math.round(perMUsed * 1e4) / 1e4, 0.2911);
  assert.equal(Math.round(discount(perMUsed, 0.4) * 1000) / 10, 27.2);
});

test("worked example: 100M undelivered pays $30 refund + $15 penalty", () => {
  const d = deliveryState(1000 * M, 0.3, 900 * M);
  assert.equal(d.escrowRemaining, 30);
  const s = slash(100 * M, 0.3, d.escrowRemaining, 60);
  assert.equal(s.refund, 30);
  assert.equal(s.refundFromEscrow, 30);
  assert.equal(s.penalty, 15);
  assert.equal(s.total, 45);
  assert.equal(s.bondReturned, 45);
});

test("uniform-price auction: everyone pays the lowest accepted price", () => {
  const r = clearAuction(
    [
      { id: "a", price: 0.34, quantity: 400 * M, at: 1 },
      { id: "b", price: 0.31, quantity: 400 * M, at: 2 },
      { id: "c", price: 0.3, quantity: 400 * M, at: 3 },
      { id: "d", price: 0.2, quantity: 400 * M, at: 4 },
    ],
    1000 * M,
    0.25,
  );
  assert.equal(r.clearingPrice, 0.3);
  assert.equal(r.sold, 1000 * M);
  assert.deepEqual(
    Object.fromEntries(r.fills.map((f) => [f.id, f.filled / M])),
    { a: 400, b: 400, c: 200, d: 0 },
  );
});

test("auction below reserve does not clear", () => {
  const r = clearAuction([{ id: "a", price: 0.2, quantity: 10 * M, at: 1 }], 100 * M, 0.25);
  assert.equal(r.clearingPrice, null);
  assert.equal(r.sold, 0);
});

test("a large miss draws the escrow, then the bond", () => {
  const d = deliveryState(1000 * M, 0.3, 0);
  const s = slash(1000 * M, 0.3, d.escrowRemaining, 60);
  assert.equal(s.refundFromEscrow, 210);
  assert.equal(s.refundFromBond, 60);
  assert.equal(s.penalty, 0);
  assert.equal(s.bondReturned, 0);
});

test("CUSP Score uses the program's weights", () => {
  const perfect = cuspScore({ deliveredShare: 1, uptime: 1, spotChecksRun: 10, spotChecksPassed: 10, latencyMs: 400 });
  assert.ok(Math.abs(perfect - 100) < 1e-9);
  // Half the latency band (2750 ms) costs 5 points; no spot checks yet counts as neutral.
  const s = cuspScore({ deliveredShare: 0.9, uptime: 0.99, spotChecksRun: 0, spotChecksPassed: 0, latencyMs: 2750 });
  assert.ok(Math.abs(s - (45 + 19.8 + 10 + 5)) < 1e-9);
});
