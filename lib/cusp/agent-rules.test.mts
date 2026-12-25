/** Agent wallet rules in the /app/agents form: reading what is typed, back again, in words, and an agent's state. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { agentDraftOf, agentRulesText, agentState, NO_AGENT_RULES, readAgentDraft, refusalWords } from "./agent-rules.ts";

const NOW = Date.UTC(2026, 11, 25, 12);

test("a draft becomes the gateway's fields and comes back the same; empty is no rule", () => {
  const d = { perRequest: "0.05", approvalAbove: "0.02", ratePerMin: "30", expires: "2027-01-31", minTier: "audited", providers: "cusp-house, alpha, cusp-house" };
  const { rules, errors } = readAgentDraft(d, NOW);
  assert.deepEqual(errors, {});
  assert.deepEqual(rules, { request_cap_micro: "50000", approval_above_micro: "20000", rate_limit_per_min: 30, expires_at: Date.UTC(2027, 1, 1), min_tier: "audited", allowed_providers: ["cusp-house", "alpha"] });
  assert.deepEqual(agentDraftOf(rules), { ...d, providers: "cusp-house, alpha" });
  assert.deepEqual(readAgentDraft(NO_AGENT_RULES, NOW).rules, { request_cap_micro: null, approval_above_micro: null, rate_limit_per_min: null, expires_at: null, min_tier: null, allowed_providers: null });
});

test("a bad value is an error, not a missing rule", () => {
  const { errors } = readAgentDraft({ perRequest: "abc", approvalAbove: "-1", ratePerMin: "0", expires: "2026-12-24", minTier: "gold", providers: "" }, NOW);
  assert.deepEqual(Object.keys(errors).sort(), ["approvalAbove", "expires", "perRequest", "ratePerMin"]);
  assert.equal(readAgentDraft({ ...NO_AGENT_RULES, ratePerMin: "601" }, NOW).errors.ratePerMin, "A whole number from 1 to 600");
  assert.equal(readAgentDraft({ ...NO_AGENT_RULES, expires: "2026-12-25" }, NOW).errors.expires, undefined, "today is still a day it may spend");
  assert.equal(readAgentDraft({ ...NO_AGENT_RULES, minTier: "gold" }, NOW).rules.min_tier, null);
});

test("rules read in words, one line each", () => {
  assert.deepEqual(agentRulesText({ request_cap_micro: "50000", approval_above_micro: "20000", rate_limit_per_min: 30, min_tier: "audited", allowed_providers: ["cusp-house"], expires_at: Date.UTC(2027, 1, 1) }), [
    "0.05 USDC a request",
    "asks you above 0.02 USDC",
    "30 requests a minute",
    "audited tier or above",
    "only cusp-house",
    "until 2027-01-31",
  ]);
  assert.deepEqual(agentRulesText({}), []);
});

test("an agent's state: revoked, stopped, paused, expired or running, in that order", () => {
  const k = { revoked_at: null, paused: false, expires_at: null };
  assert.equal(agentState(k, null, NOW), "running");
  assert.equal(agentState({ ...k, paused: true }, null, NOW), "paused");
  assert.equal(agentState({ ...k, paused: true }, NOW - 1, NOW), "stopped");
  assert.equal(agentState({ ...k, expires_at: NOW }, null, NOW), "expired");
  assert.equal(agentState({ ...k, revoked_at: 1 }, NOW - 1, NOW), "revoked");
  assert.equal(refusalWords("request_cap"), "Over the per-request cap");
  assert.equal(refusalWords("something_new"), "something_new");
});
