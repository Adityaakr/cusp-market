import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiApproval } from "./api-types.ts";
import { approvalWords, askAboveFor, decidedText, groupApprovals, readAllowance, requestsText } from "./approvals.ts";

const row = (id: string, prefix: string, needed: string, expires = 100, status: ApiApproval["status"] = "pending"): ApiApproval => ({ id, key_prefix: prefix, key_name: `${prefix}-agent`, created_at: 0, status, model: "m", needed_micro: needed, decided_at: null, used_at: null, expires_at: expires });

test("waiting requests are grouped by agent with an exact total, soonest to run out first", () => {
  const g = groupApprovals([row("a", "one", "501", 90), row("x", "two", "9", 80), row("b", "one", "637", 95), row("c", "one", "1271", 85), row("late", "one", "5", 50), row("done", "one", "5", 99, "denied")], 50);
  assert.deepEqual(g.map((x) => [x.name, x.rows.map((r) => r.id)]), [["two-agent", ["x"]], ["one-agent", ["c", "a", "b"]]]);
  assert.equal(requestsText(g[1]!.rows), "3 requests, up to 0.002409 USDC total");
  assert.equal(requestsText(g[0]!.rows), "1 request, up to 0.000009 USDC");
  assert.deepEqual(groupApprovals([row("a", "one", "5", 50)], 50), [], "gone the moment it runs out");
});

test("the ask-above amount offered covers the request, rounded up to two figures", () => {
  assert.deepEqual(["501", "637", "1271", "1300", "9", "10", "99901"].map(askAboveFor), ["510", "640", "1300", "1300", "9", "10", "100000"]);
  for (let n = 1; n < 20_000; n += 7) assert.ok(BigInt(askAboveFor(String(n))) >= BigInt(n));
});

test("the allowance form takes an amount and 1 to 1440 whole minutes", () => {
  assert.deepEqual(readAllowance({ amount: " 0.05 ", minutes: "60" }), { amountMicro: "50000", minutes: 60, errors: {} });
  assert.deepEqual(Object.keys(readAllowance({ amount: "", minutes: "" }).errors), ["amount", "minutes"]);
  for (const amount of ["0", "-1", "1e3", "0.0000001"]) assert.ok(readAllowance({ amount, minutes: "5" }).errors.amount, amount);
  for (const minutes of ["0", "1441", "1.5", "-3"]) assert.ok(readAllowance({ amount: "1", minutes }).errors.minutes, minutes);
});

test("outcomes and decisions in words", () => {
  assert.equal(approvalWords({ status: "expired", reason: "not_approved_in_time" }), "not approved in time");
  assert.equal(approvalWords({ status: "expired", reason: "not_used_in_time" }), "approved, not used in time");
  assert.equal(approvalWords({ status: "denied", reason: "denied_by_owner" }), "denied");
  assert.equal(decidedText("approve", 3, 3), "3 approved");
  assert.equal(decidedText("deny", 1, 3), "1 denied, 2 no longer waiting");
});
