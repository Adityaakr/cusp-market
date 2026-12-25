import assert from "node:assert/strict";
import { test } from "node:test";
import { inviteCode, inviteRefusal, inviteUrl, referralProgress, referralTag } from "./referrals.ts";

const progress = { chain_status: "probation", probation_passed: false, correct_requests: 40, needed: 100, recent_fault: false };

test("codes forgive case, spaces and look-alike letters, and refuse anything else", () => {
  assert.equal(inviteCode(" ab0o-il12 "), "AB001112");
  assert.equal(inviteCode("7K3M9QXZ"), "7K3M9QXZ");
  assert.equal(inviteCode("short"), null);
  assert.equal(inviteCode("7K3M9QXU"), null);
  assert.equal(inviteCode(null), null);
});

test("the link opens the provider console with the code", () => {
  assert.equal(inviteUrl("https://cusp.fi/", "7K3M9QXZ"), "https://cusp.fi/app/provider?invite=7K3M9QXZ");
});

test("each state has a word, and progress says what is left without naming any amount of money", () => {
  assert.deepEqual(referralTag({ state: "counted" }), { status: "active", label: "counted" });
  assert.equal(referralTag({ state: "not_counted" }).label, "not counted");
  assert.equal(referralProgress({ state: "waiting", reason: null, progress }), "On probation, 40 of 100 correct requests to real buyers.");
  assert.equal(referralProgress({ state: "waiting", reason: null, progress: { ...progress, probation_passed: true, correct_requests: 140, recent_fault: true } }), "Probation finished, 100 of 100 correct requests to real buyers; held back by a failed check in the last 30 days.");
  assert.equal(referralProgress({ state: "not_counted", reason: "Not counted: the same node serves both providers.", progress }), "Not counted: the same node serves both providers.");
  for (const state of ["counted", "waiting", "not_registered", "not_counted"] as const) assert.doesNotMatch(referralProgress({ state, reason: null, progress }), /\$|USDC|reward|earn/i);
});

test("refusals are explained", () => {
  assert.match(inviteRefusal("self_referral", "x"), /own invite/);
  assert.equal(inviteRefusal("something_else", "fallback"), "fallback");
});
