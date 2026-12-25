/**
 * Agent wallets (docs/agent-wallets.md): every rule an owner sets on an agent key refuses before any money is held,
 * with a code and the rule it names. Route rules are pure (src/keys/policy.ts); the owner's switches and the rate limit
 * are checked in the ledger core where holds are serialised (src/payments/channel-session.ts).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG, findModel } from "../src/catalog/models";
import { prepareChat } from "../src/chat/prepare";
import { ApiError } from "../src/errors";
import {
  approvalProblem,
  approvalRequired,
  approvalStatus,
  catalogFor,
  checkState,
  columnsOf,
  EMPTY_ROW,
  endpointAllowed,
  keyBody,
  lift,
  policyOf,
  policyView,
  requestCapError,
  routingRuleError,
  rowValues,
  withKeyPrice,
  POLICY_COLUMN_LIST,
  type KeyPolicy,
  type RoutingRule,
} from "../src/keys/policy";
import { ChannelSessionCore } from "../src/payments/channel-session";
import { MemoryStorage } from "../src/payments/storage";
import type { HoldResult } from "../src/payments/types";
import { askedModels, maxOutputOf, planModels } from "../src/routing/models";
import type { Endpoint, Tier } from "../src/routing/route";

const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
const QWEN8 = "qwen/qwen3-8b";
const GEMMA = "google/gemma-4-26b-a4b-it";
const NONE: KeyPolicy = { dailyCapMicro: null, totalCapMicro: null, allowedModels: null, maxPrice: null, backupModel: null };

function ep(model: string, provider: string, name: string, tier: Tier, priceIn = 50_000n, priceOut = 200_000n): Endpoint {
  return { provider, signer: `S-${provider}-${model}`, name, operator: "independent", model, manifestRoot: "r", quantization: "bf16", contextLength: 32768, maxOutput: 4096, supports: { tools: true, json: true, reasoning: false }, price: { priceIn, priceOut, priceCached: priceIn }, offerVersion: 1, status: "active", tier, scoreBps: 5000, capacity: 8, inflight: 0, ttftP50Ms: 200, tpsP50: 40 };
}
const live = [ep(QWEN8, "PA", "alpha", "signed"), ep(QWEN8, "PB", "beta", "audited", 100_000n, 400_000n), ep(GEMMA, "PC", "gamma", "signed", 100_000n, 300_000n)];

/** What the chat route does with a key's routing rules: filter endpoints, plan, and on nothing, name the rule. */
function route(rules: Partial<KeyPolicy>, body: Record<string, unknown>, endpoints = live) {
  const p = { ...NONE, ...rules };
  const raw = { messages: [{ role: "user", content: "hi" }], ...body };
  const asked = askedModels(raw);
  const prep = prepareChat(raw, findModel(asked.asked[0]!) ?? CATALOG[0]!, 7, maxOutputOf(asked.asked));
  const planFor = (q: KeyPolicy) => planModels({ asked, prep: q.maxPrice ? { ...prep, prefs: withKeyPrice(prep.prefs, q.maxPrice) } : prep, endpoints: endpoints.filter((e) => endpointAllowed(q, e)), fees, catalog: catalogFor(p), backup: p.backupModel }).choices;
  const choices = planFor(p);
  if (choices.length) return { choices, error: null };
  return { choices, error: routingRuleError(p, endpoints, (lifted: RoutingRule[]) => planFor(lift(p, lifted)), fees) };
}

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ApiError, String(e));
    return { status: e.status, code: e.code, ...e.extra } as Record<string, unknown> & { status: number; code: string };
  }
  assert.fail("expected a refusal");
};

test("the new rules are read, stored and shown under the names docs/agent-wallets.md gives; pause is state, stamped by the owner", () => {
  const body = keyBody.parse({ request_cap_micro: "20000", allowed_providers: ["alpha", "PB", "alpha"], min_tier: "audited", rate_limit_per_min: 30, expires_at: 1798761600000, approval_above_micro: "10000", paused: true });
  const cols = columnsOf(body, 1798000000000);
  assert.deepEqual(cols, { request_cap_micro: "20000", allowed_providers: '["alpha","PB"]', min_tier: "audited", rate_limit_per_min: 30, expires_at: 1798761600000, approval_above_micro: "10000", paused_at: 1798000000000 });
  const view = policyView(policyOf({ ...EMPTY_ROW, ...cols }));
  assert.deepEqual(
    { ...view },
    { daily_cap_micro: null, total_cap_micro: null, allowed_models: null, max_price: null, backup_model: null, request_cap_micro: "20000", allowed_providers: ["alpha", "PB"], min_tier: "audited", rate_limit_per_min: 30, expires_at: 1798761600000, approval_above_micro: "10000", paused: true, paused_at: 1798000000000 },
  );
  assert.deepEqual(columnsOf(keyBody.parse({ paused: false })), { paused_at: null }, "resume clears the pause");
  assert.deepEqual(columnsOf(keyBody.parse({ allowed_providers: null, min_tier: null, expires_at: null })), { allowed_providers: null, min_tier: null, expires_at: null }, "null clears a rule");
  assert.equal(rowValues({ ...EMPTY_ROW, ...cols }).length, POLICY_COLUMN_LIST.length);
  for (const bad of [{ request_cap_micro: 5 }, { request_cap_micro: "-1" }, { min_tier: "gold" }, { rate_limit_per_min: 0 }, { rate_limit_per_min: 601 }, { rate_limit_per_min: 1.5 }, { expires_at: 1700 }, { allowed_providers: [] }, { approval_above_micro: "1e6" }, { paused: "yes" }])
    assert.equal(keyBody.safeParse(bad).success, false, JSON.stringify(bad));
});

test("a stopped, paused or expired agent is refused before routing, naming the switch", () => {
  const now = 1_798_000_000_000;
  assert.deepEqual(refusal(() => checkState(NONE, now, now - 5)), { status: 403, code: "agents_stopped", rule: "agents_stopped", stopped_at: now - 5 });
  assert.deepEqual(refusal(() => checkState({ ...NONE, pausedAt: now - 9 }, now)), { status: 403, code: "agent_paused", rule: "paused", paused_at: now - 9 });
  assert.deepEqual(refusal(() => checkState({ ...NONE, expiresAt: now }, now)), { status: 403, code: "agent_expired", rule: "expires_at", expires_at: now });
  checkState({ ...NONE, expiresAt: now + 1 }, now);
  checkState(null, now);
});

test("allowed_providers keeps the agent on the providers it names, by id or name, and refuses when none of them is live", () => {
  assert.deepEqual(route({ allowedProviders: ["beta"] }, { model: QWEN8 }).choices[0]!.routed.endpoints.map((e) => e.name), ["beta"]);
  assert.deepEqual(route({ allowedProviders: ["PA"] }, { model: QWEN8 }).choices[0]!.routed.endpoints.map((e) => e.name), ["alpha"]);
  const { error } = route({ allowedProviders: ["nobody"] }, { model: QWEN8, fallbacks: false });
  assert.equal(error?.code, "provider_not_allowed");
  assert.equal(error?.status, 403);
  assert.deepEqual(error?.extra, { rule: "allowed_providers", allowed_providers: ["nobody"], live_providers: ["alpha", "beta"] });
});

test("min_tier routes only to endpoints at or above it, and refuses with the best live tier when none is", () => {
  assert.deepEqual(route({ minTier: "audited" }, { model: QWEN8 }).choices[0]!.routed.endpoints.map((e) => e.name), ["beta"]);
  const { error } = route({ minTier: "re-executed" }, { model: QWEN8, fallbacks: false });
  assert.equal(error?.code, "tier_not_allowed");
  assert.deepEqual(error?.extra, { rule: "min_tier", min_tier: "re-executed", best_tier: "audited" });
});

test("when several routing rules are in the way, lifting them in order names the one that made the difference", () => {
  // Only beta is audited and only alpha is allowed: lifting the provider rule lets beta serve, so that rule is named.
  const both = route({ allowedProviders: ["alpha"], minTier: "audited" }, { model: QWEN8, fallbacks: false });
  assert.equal(both.error?.code, "provider_not_allowed");
  // Price: every provider is too dear, the allowed one too. Lifting providers is not enough; lifting the price is.
  const price = route({ allowedProviders: ["beta"], maxPrice: { completion: 0.1 } }, { model: QWEN8, fallbacks: false });
  assert.equal(price.error?.code, "price_above_key_limit");
  assert.equal(price.error?.extra.rule, "max_price");
  // Nothing would serve without the rules either: no rule is blamed.
  assert.equal(route({ allowedProviders: ["alpha"] }, { model: QWEN8, fallbacks: false }, []).error, null);
});

test("a request over the per-request cap and one over the approval threshold are refused with what would pass", () => {
  const cap = requestCapError("20000", 31_000n);
  assert.deepEqual([cap.status, cap.code, cap.extra], [403, "request_cap", { rule: "request_cap_micro", cap_micro: "20000", needed_micro: "31000" }]);
  assert.match(cap.message, /0\.031 USDC.*0\.02 USDC per request/);
  const ask = approvalRequired("apr_1", "10000", 15_000n, 1798000000000);
  assert.deepEqual([ask.status, ask.code], [403, "approval_required"]);
  assert.deepEqual(ask.extra, { rule: "approval_above_micro", approval_id: "apr_1", threshold_micro: "10000", needed_micro: "15000", expires_at: 1798000000000, approve_url: "https://cusp.fi/app/agents" });
});

test("an approval is good once, for its own key and body, up to the worst case approved, until it expires", () => {
  const now = 1_000;
  const a = { key_hash: "k", body_hash: "b", needed_micro: "15000", status: "approved", used_at: null, expires_at: 2_000 };
  assert.equal(approvalProblem(a, "k", "b", 15_000n, now), null);
  assert.equal(approvalProblem(a, "k", "b", 14_000n, now), null, "a cheaper route is fine");
  assert.match(approvalProblem(a, "k", "b", 15_001n, now)!, /approved up to 15000/);
  assert.equal(approvalProblem(a, "other", "b", 1n, now), "unknown approval", "another key cannot use it");
  assert.equal(approvalProblem(a, "k", "c", 1n, now), "approved for a different request body");
  assert.equal(approvalProblem({ ...a, status: "pending" }, "k", "b", 1n, now), "pending");
  assert.equal(approvalProblem({ ...a, status: "denied" }, "k", "b", 1n, now), "denied");
  assert.equal(approvalProblem({ ...a, used_at: 900 }, "k", "b", 1n, now), "used");
  assert.equal(approvalProblem(a, "k", "b", 1n, 2_000), "expired");
  assert.equal(approvalProblem(null, "k", "b", 1n, now), "unknown approval");
  assert.equal(approvalStatus({ status: "pending", used_at: null, expires_at: 2_000 }, 2_000), "expired");
  assert.equal(approvalStatus({ status: "denied", used_at: null, expires_at: 2_000 }, 3_000), "denied");
  assert.equal(approvalStatus({ status: "approved", used_at: 1_500, expires_at: 2_000 }, 3_000), "used");
});

const code = (r: HoldResult) => (r.ok ? "ok" : r.code);

test("pause, revoke and the account's stop refuse the key's next hold at once, other keys keep going, and resume restores it", async () => {
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => 1_798_000_000_000 });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const k1 = { dailyMicro: "1000000", key: "k1" };
  const k2 = { dailyMicro: "1000000", key: "k2" };
  assert.equal(code(await core.hold("1", "100", null, { caps: k1 })), "ok");
  await core.setKeyState("k1", { pausedAt: 5 });
  const paused = await core.hold("2", "100", null, { caps: k1 });
  assert.equal(code(paused), "agent_paused");
  assert.equal(!paused.ok && paused.at, 5);
  assert.equal(code(await core.hold("3", "100", null, { caps: k2 })), "ok", "another key is not paused");
  assert.equal(code(await core.hold("3b", "100")), "ok", "the owner's own session is not paused");
  await core.setKeyState("*", { stoppedAt: 6 });
  assert.equal(code(await core.hold("4", "100", null, { caps: k2 })), "agents_stopped");
  await core.setKeyState("*", { stoppedAt: null });
  await core.setKeyState("k1", { pausedAt: null });
  assert.equal(code(await core.hold("5", "100", null, { caps: k1 })), "ok", "resumed");
  await core.setKeyState("k1", { revokedAt: 7 });
  assert.equal(code(await core.hold("6", "100", null, { caps: k1 })), "agent_revoked");
  assert.equal((await core.view()).heldMicro, "400", "no refused request holds anything");
});

test("a key's rate limit counts the holds it took in the last minute, refuses with when to retry, and lets the next minute through", async () => {
  let now = 1_798_000_000_000;
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => now });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const caps = { dailyMicro: "1000000", key: "k1", keyRatePerMin: 2 };
  assert.equal(code(await core.hold("1", "10", null, { caps })), "ok");
  now += 10_000;
  assert.equal(code(await core.hold("2", "10", null, { caps })), "ok");
  const r = await core.hold("3", "10", null, { caps });
  assert.equal(code(r), "agent_rate_limit");
  assert.equal(!r.ok && r.retryAfterS, 50);
  assert.equal(code(await core.hold("3b", "10", null, { caps: { ...caps, keyRatePerMin: null } })), "ok", "a later hold of the same request (another model) does not count");
  assert.equal(code(await core.hold("4", "10", null, { caps: { ...caps, keyTotalMicro: "5" } })), "agent_rate_limit", "the rate limit comes before the caps");
  now += 50_001;
  assert.equal(code(await core.hold("5", "10", null, { caps: { ...caps, keyTotalMicro: "5" } })), "key_total_cap", "the first one left the window; this one is refused by the cap");
  assert.equal(code(await core.hold("6", "10", null, { caps })), "ok", "a refused hold is not counted");
  assert.equal(code(await core.hold("7", "10", null, { caps })), "agent_rate_limit");
});
