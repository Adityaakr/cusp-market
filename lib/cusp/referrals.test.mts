import assert from "node:assert/strict";
import { test } from "node:test";
import { bpsPct, inviteCode, inviteRefusal, inviteUrl, per100, referralProgress, referralTag, rewardMoney, shareState } from "./referrals.ts";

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

test("amounts are named as devnet USDC, and the parts add up to CUSP's fee", () => {
  const p = { currency: "devnet USDC", fee_bps: 200, share_bps: 100, rebate_bps: 50 } as Parameters<typeof per100>[0];
  assert.equal(rewardMoney("20000", p), "0.02 devnet USDC");
  assert.equal(`${bpsPct(100)} ${bpsPct(50)}`, "1% 0.5%");
  const x = per100(p);
  assert.deepEqual(x, { fee: 2, share: 1, rebate: 0.5, kept: 0.5 });
  assert.equal(x.share + x.rebate + x.kept, x.fee);
});

test("the share says when it starts, runs, ended or stopped", () => {
  const r = { tokens: 0, threshold: 1_000_000, tokens_left_out: 0, started_at: null, ends_at: null, stopped_at: null, stop_reason: null, earned_micro: "0", paid_micro: "0", rebate: { from: null, until: null, earned_micro: "0", paid_micro: "0" }, record: null };
  assert.equal(shareState(r), "Starts at 1M tokens, after probation.");
  assert.match(shareState({ ...r, started_at: 1, ends_at: Date.now() + 1e9 }), /^Paying until/);
  assert.match(shareState({ ...r, started_at: 1, ends_at: 2 }), /^Ended/);
  assert.match(shareState({ ...r, stopped_at: 1, stop_reason: "flagged" }), /flagged/);
});

test("refusals are explained", () => {
  assert.match(inviteRefusal("self_referral", "x"), /own invite/);
  assert.equal(inviteRefusal("something_else", "fallback"), "fallback");
});
