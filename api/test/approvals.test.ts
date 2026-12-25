/** The approval queue against the real schema (src/keys/approvals.ts, docs/agent-wallets.md "Approvals"). */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { allowanceBody, approvalState, approvalView, approveBody, askOwner, checkAskAbove, closeAnswered, decideApprovals, decideBody, findApproval, listApprovals, raiseAskAbove } from "../src/keys/approvals";
import { APPROVAL_TTL_MS } from "../src/keys/policy";
import { d1 } from "./support/d1";

const NOW = 1_798_000_000_000;
let db: D1Database;
const key = (hash: string, account = "owner", above: string | null = "400") =>
  db.prepare("INSERT INTO api_keys (hash, account, name, prefix, created_at, approval_above_micro) VALUES (?, ?, ?, ?, 0, ?)").bind(hash, account, `agent-${hash}`, `cusp_sk_${hash}`, above).run();
const ask = (id: string, worst: bigint, o: { keyHash?: string; account?: string; body?: string; at?: number } = {}) => askOwner(db, { id, account: o.account ?? "owner", keyHash: o.keyHash ?? "k1", bodyHash: o.body ?? id, model: "m", worst }, o.at ?? NOW);
const waiting = async (now = NOW) => (await listApprovals(db, "owner", true, 50, now)).map((a) => approvalView(a, now)).filter((a) => a.status === "pending").map((a) => a.id).sort();

beforeEach(async () => {
  db = d1();
  await key("k1");
  await key("k2");
  await key("k3", "someone-else");
});

test("asking again for the same body reuses the waiting request; a dearer one is new", async () => {
  assert.equal((await ask("a1", 500n, { body: "b" })).id, "a1");
  assert.equal((await ask("a2", 500n, { body: "b" })).id, "a1");
  assert.equal((await ask("a3", 600n, { body: "b" })).id, "a3");
  assert.equal((await ask("a4", 500n, { body: "b", at: NOW + APPROVAL_TTL_MS + 1 })).id, "a4", "one that ran out is not reused");
});

test("a batch decides only the named requests that wait, in time, on the owner's account", async () => {
  await ask("a1", 500n);
  await ask("a2", 600n);
  await ask("late", 700n);
  await ask("theirs", 500n, { keyHash: "k3", account: "someone-else" });
  await ask("old", 500n, { at: NOW - APPROVAL_TTL_MS });
  assert.deepEqual((await decideApprovals(db, "owner", ["a1", "a2", "theirs", "old", "none"], "approve", NOW)).sort(), ["a1", "a2"]);
  assert.deepEqual(await waiting(), ["late"], "one the owner did not name still waits");
  assert.equal((await findApproval(db, "someone-else", "theirs"))!.status, "pending");
  assert.deepEqual(await decideApprovals(db, "owner", ["a1"], "deny", NOW), [], "a decision is final");
  assert.equal(decideBody.safeParse({ decision: "approve", ids: [] }).success, false);
  assert.equal(decideBody.safeParse({ decision: "maybe", ids: ["a"] }).success, false);
  assert.deepEqual(decideBody.parse({ decision: "deny", ids: ["a", "a"] }).ids, ["a"]);
});

test("raising the ask-above amount covers similar requests, never lowers it, and undoing puts them back", async () => {
  await ask("a1", 500n);
  await ask("a2", 505n);
  await ask("big", 900n);
  await ask("other", 500n, { keyHash: "k2" });
  const a1 = (await findApproval(db, "owner", "a1"))!;
  assert.throws(() => checkAskAbove(a1, "499"), (e: { code: string }) => e.code === "ask_above_too_low");
  checkAskAbove(a1, "510");
  assert.throws(() => checkAskAbove({ ...a1, agent_key: "agent" }, "510"), (e: { code: string }) => e.code === "rules_signed_onchain", "the rules of an agent registered on Solana change with a signature");
  assert.deepEqual(await raiseAskAbove(db, "owner", "k1", "510"), { previous_micro: "400", micro: "510" });
  assert.deepEqual(await waiting(), ["big", "other"], "only this agent, only what the new amount covers");
  const a2 = approvalView((await findApproval(db, "owner", "a2"))!, NOW);
  assert.deepEqual([a2.status, a2.reason], ["approved", "ask_above_raised"], "the agent polling it is told to go ahead");
  assert.equal(await raiseAskAbove(db, "owner", "k1", "450"), null, "never lowered");
  assert.equal(await raiseAskAbove(db, "someone-else", "k1", "9000"), null, "only by its owner");
  await db.prepare("UPDATE api_keys SET approval_above_micro = '400' WHERE hash = 'k1'").run();
  assert.deepEqual(await waiting(), ["a1", "a2", "big", "other"], "undone: they wait again");
  await db.prepare("UPDATE api_keys SET approval_above_micro = NULL WHERE hash = 'k2'").run();
  assert.equal(await raiseAskAbove(db, "owner", "k2", "9000"), null, "a key that never asks gets no amount");
  assert.equal(approveBody.safeParse({ ask_above_micro: "0" }).success, false);
  assert.equal(approveBody.safeParse({}).success, true);
});

test("an approval's state says why, for the agent to branch on", () => {
  const a = { status: "pending", needed_micro: "500", used_at: null, expires_at: NOW + 1 };
  const k = { askAboveMicro: "400" };
  const at = (row: object, rules: object = k, now = NOW) => {
    const s = approvalState({ ...a, ...row }, { ...k, ...rules }, now);
    return `${s.status}/${s.reason}`;
  };
  assert.equal(at({}), "pending/null");
  assert.equal(at({}, k, NOW + 1), "expired/not_approved_in_time");
  assert.equal(at({ status: "approved" }), "approved/null");
  assert.equal(at({ status: "approved" }, k, NOW + 1), "expired/not_used_in_time");
  assert.equal(at({ status: "denied" }, k, NOW + 1), "denied/denied_by_owner");
  assert.equal(at({ used_at: 5 }), "used/null");
  assert.equal(at({}, { allowanceLeftMicro: "500" }), "approved/allowance");
  assert.equal(at({}, { allowanceLeftMicro: "499" }), "pending/null", "an allowance too small for it changes nothing");
  assert.equal(at({}, { askAboveMicro: "500" }), "approved/ask_above_raised");
  assert.equal(at({}, { askAboveMicro: null }, NOW + 1), "expired/not_approved_in_time", "a rule changed later does not rewrite what happened");
});

test("the queue leaves out requests that ran out and agents that were revoked; the log keeps them", async () => {
  await ask("a1", 500n);
  await ask("gone", 500n, { keyHash: "k2" });
  await db.prepare("UPDATE api_keys SET revoked_at = 5 WHERE hash = 'k2'").run();
  assert.deepEqual(await waiting(), ["a1"]);
  const later = NOW + APPROVAL_TTL_MS;
  assert.deepEqual(await waiting(later), []);
  const log = (await listApprovals(db, "owner", false, 50, later)).map((a) => approvalView(a, later));
  assert.deepEqual(log.find((a) => a.id === "a1")!.reason, "not_approved_in_time");
});

test("a waiting request answered without a decision is closed as used", async () => {
  await ask("a1", 500n, { body: "b" });
  await ask("a2", 500n, { body: "c" });
  await closeAnswered(db, "k1", "b", NOW + 5);
  assert.equal(approvalView((await findApproval(db, "owner", "a1"))!, NOW + 9).status, "used");
  assert.deepEqual(await waiting(), ["a2"]);
  await decideApprovals(db, "owner", ["a2"], "approve", NOW + 6);
  await closeAnswered(db, "k1", "c", NOW + 7);
  const a2 = approvalView((await findApproval(db, "owner", "a2"))!, NOW + 9);
  assert.deepEqual([a2.status, a2.decided_at, a2.used_at], ["used", NOW + 6, NOW + 7], "approved, then covered another way: used, with its own decision time");
});

test("an allowance is a positive amount for 1 minute to 24 hours", () => {
  const ok = (amount_micro: unknown, minutes: unknown) => allowanceBody.safeParse({ amount_micro, minutes }).success;
  assert.ok(ok("5000", 60) && ok("1", 1) && ok("5000", 1440));
  for (const [a, m] of [["0", 60], ["-5", 60], ["0.5", 60], [5000, 60], ["5000", 0], ["5000", 1441], ["5000", 1.5], ["5000", "60"]] as const) assert.ok(!ok(a, m), `${a} for ${m}`);
});
