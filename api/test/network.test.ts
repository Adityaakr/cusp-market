import assert from "node:assert/strict";
import { test } from "node:test";

import { settlementRows, splitMargin } from "../src/network";
import type { OpsReport } from "../src/payments/ops-core";

test("a PaymentsOps pass becomes ledger rows: only sent transactions, with their amounts", () => {
  const report: OpsReport = {
    at: 1_000,
    dryRun: false,
    providers: [],
    channels: 2,
    leg1: [
      { at: 990, kind: "settled", channels: ["A", "B"], signature: "s1", detail: { count: 2, total: "150000" } },
      { at: 991, kind: "sealed_with_voucher", channels: ["C"], signature: "s2", detail: { settled: "70000", cooperative: true } },
      { at: 991, kind: "distributed", channels: ["C"], signature: "s2", detail: { count: 1, final: true } },
      { at: 992, kind: "error", channels: ["D"], detail: { message: "rpc" } },
    ],
    leg2: [
      { kind: "opened", provider: "P", channel: "X", signature: "s3", detail: { deposit: "2000000", salt: "1", voucher: null } },
      { kind: "opened", provider: "Q", channel: "Y", detail: { deposit: "1", adopted: true, voucher: null } },
      { kind: "topped_up", provider: "P", channel: "X", signature: "s4", detail: { added: "500000", deposit: "2500000", voucher: null } },
      { kind: "distributed", provider: "P", channel: "X", signature: "s5", detail: { settled: "40000", refunded: "2460000" } },
      { kind: "missing", provider: "R", channel: "Z", detail: { misses: 1 } },
    ],
  };
  assert.deepEqual(
    settlementRows(report).map((r) => [r.signature, r.kind, r.leg, r.channels, r.channel, r.amount_micro]),
    [
      ["s1", "settled", 1, 2, null, "150000"],
      ["s2", "sealed_with_voucher", 1, 1, "C", "70000"],
      ["s3", "opened", 2, 1, "X", "2000000"],
      ["s4", "topped_up", 2, 1, "X", "500000"],
      ["s5", "distributed", 2, 1, "X", "40000"],
    ],
  );
});

test("the margin above the providers' share splits into CUSP's fee and the developers' share", () => {
  assert.deepEqual(splitMargin(1_000n, { feeBps: 500, devShareBps: 400, royaltyBps: 100 }), { fees: 500n, dev: 500n });
  assert.deepEqual(splitMargin(999n, { feeBps: 200, devShareBps: 100, royaltyBps: 0 }), { fees: 666n, dev: 333n });
  assert.deepEqual(splitMargin(0n, { feeBps: 200, devShareBps: 100, royaltyBps: 0 }), { fees: 0n, dev: 0n });
  assert.deepEqual(splitMargin(10n, { feeBps: 0, devShareBps: 0, royaltyBps: 0 }), { fees: 0n, dev: 0n });
});
