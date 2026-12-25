/** Agent wallet rules in the /app/agents form: reading what is typed, back again, in words, and an agent's state. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { agentDraftOf, agentState, NO_AGENT_RULES, readAgentDraft, refusalWords, ruleChips, rulesSentence } from "./agent-rules.ts";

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

test("rules read as short labels, the budget first, with the names behind a count", () => {
  const rules = { daily_cap_micro: "500000", total_cap_micro: "1000000", request_cap_micro: "1000", approval_above_micro: "400", rate_limit_per_min: 30, allowed_models: ["a/one", "b/two"], min_tier: "signed" as const, allowed_providers: ["cusp-house"], expires_at: Date.UTC(2027, 1, 1) };
  assert.deepEqual(ruleChips(rules, (id) => id.toUpperCase()), [
    { label: "Daily", value: "0.50 USDC" },
    { label: "Total", value: "1 USDC" },
    { label: "Per request", value: "0.001 USDC" },
    { label: "Approval above", value: "0.0004 USDC" },
    { label: "Rate", value: "30/min" },
    { label: "Models", value: "2", names: "A/ONE, B/TWO" },
    { label: "Tier", value: "signed+" },
    { label: "Provider", value: "cusp-house" },
    { label: "Until", value: "2027-01-31" },
  ]);
  assert.deepEqual(ruleChips({ allowed_models: ["a/one"], min_tier: "re-executed" }), [{ label: "Model", value: "a/one" }, { label: "Tier", value: "re-executed" }]);
  assert.deepEqual(ruleChips({}), []);
});

test("an agent's state: revoked, stopped, paused, expired or running, in that order", () => {
  const k = { revoked_at: null, paused: false, expires_at: null };
  assert.equal(agentState(k, null, NOW), "running");
  assert.equal(agentState({ ...k, paused: true }, null, NOW), "paused");
  assert.equal(agentState({ ...k, paused: true }, NOW - 1, NOW), "stopped");
  assert.equal(agentState({ ...k, expires_at: NOW }, null, NOW), "expired");
  assert.equal(agentState({ ...k, revoked_at: 1 }, NOW - 1, NOW), "revoked");
  assert.equal(agentState({ ...k, onchain: { state: "active" } }, null, NOW), "running");
  assert.equal(agentState({ ...k, onchain: { state: "policy_hash_mismatch" } }, null, NOW), "held", "nothing it sends is served until the rules are signed");
  assert.equal(agentState({ ...k, onchain: { state: "revoked" } }, null, NOW), "revoked", "revoked on Solana only");
  assert.equal(refusalWords("request_cap"), "Over the per-request cap");
  assert.equal(refusalWords("something_new"), "something_new");
});

test("the rules read as one sentence, and no cap is said plainly", () => {
  const name = (id: string) => ({ "a/one": "Qwen3 8B", "b/two": "Gemma 4" })[id] ?? id;
  assert.equal(
    rulesSentence({ daily_cap_micro: "500000", total_cap_micro: "1000000", approval_above_micro: "400", allowed_models: ["a/one", "b/two"], rate_limit_per_min: 30, expires_at: Date.UTC(2027, 1, 1) }, name),
    "Spends up to 0.50 USDC a day and 1 USDC in total; asks you above 0.0004 USDC; uses only Qwen3 8B and Gemma 4; sends up to 30 requests a minute; stops after 31 Jan 2027.",
  );
  assert.equal(rulesSentence({}), "Has no spending cap, so it can use all your credits; may use any model.");
  assert.equal(rulesSentence({ request_cap_micro: "1000", min_tier: "metered", allowed_providers: ["cusp-house"] }), "Spends up to 0.001 USDC a request; may use any model; needs the metered tier or above; buys only from cusp-house.");
});
