/**
 * The network ledger sums the program's per-block counters; nothing is estimated. Run: npm run test:cusp
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { explorerTxUrl, flowsByMonth, networkLedger } from "./network.ts";
import type { Block, MarketStats, ModelUsage, Provider } from "./types.ts";

const ledger = (o: Partial<Block["ledger"]>): Block["ledger"] => ({
  proceeds: 0,
  advancePaid: 0,
  escrowHeld: 0,
  escrowReleased: 0,
  feesPaid: 0,
  bondLocked: 0,
  refunded: 0,
  penaltyPaid: 0,
  ...o,
});

const block = (id: string, month: string, status: Block["status"], l: Partial<Block["ledger"]>, sold = 0, delivered = 0) =>
  ({ id, deliveryMonth: month, status, sold, delivered, ledger: ledger(l) }) as Block;

const stats = { escrowHeld: 210, feesCollected: 15 } as MarketStats;

// The product doc's worked example: $300 sale, $90 advance, $210 escrow; a 100M miss pays $30 + $15.
const blocks = [
  block("a", "2027-01", "settled", { proceeds: 300, advancePaid: 90, escrowReleased: 180, refunded: 30, penaltyPaid: 15 }, 1000, 900),
  block("b", "2027-02", "delivering", { proceeds: 300, advancePaid: 90 }, 1000, 0),
  block("c", "2027-03", "commit", {}),
];

test("sums the per-block counters", () => {
  const l = networkLedger({ blocks, providers: [{ bond: 120, bondLocked: 60 } as Provider], usage: [], stats });
  assert.equal(l.primarySales, 600);
  assert.equal(l.advancesPaid, 180);
  assert.equal(l.escrowReleased, 180);
  assert.equal(l.inEscrow, 210);
  assert.equal(l.refunds, 30);
  assert.equal(l.bondPenalties, 15);
  assert.equal(l.fees, 15);
  assert.equal(l.bondsPosted, 120);
  assert.equal(l.blocksSettled, 1);
  assert.equal(l.blocksWithMiss, 1);
});

test("royalties are null unless the source tracks them", () => {
  assert.equal(networkLedger({ blocks, providers: [], usage: [{ model: "m" } as ModelUsage], stats }).royalties, null);
  const tracked = networkLedger({ blocks, providers: [], usage: [{ model: "m", devEarned: 1.5 }, { model: "n", devEarned: 0.25 }] as ModelUsage[], stats });
  assert.equal(tracked.royalties, 1.75);
});

test("flows by delivery month skip unsold blocks and sort oldest first", () => {
  assert.deepEqual(flowsByMonth([blocks[1], blocks[2], blocks[0]]), [
    { month: "2027-01", advances: 90, released: 180, refunds: 30 },
    { month: "2027-02", advances: 90, released: 0, refunds: 0 },
  ]);
});

test("explorer links point at the app's own cluster", () => {
  assert.equal(
    explorerTxUrl("sig", "http://127.0.0.1:18899"),
    "https://explorer.solana.com/tx/sig?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A18899",
  );
  assert.equal(explorerTxUrl("sig", "https://api.mainnet-beta.solana.com"), "https://explorer.solana.com/tx/sig");
});
