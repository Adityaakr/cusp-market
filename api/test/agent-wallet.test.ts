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
  approvalInvalid,
  approvalProblem,
  approvalRequired,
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
  const why = (row: typeof a | { used_at: number } | null, key = "k", body = "b", worst = 1n, at = now) => approvalProblem(row as never, key, body, worst, at)?.reason ?? null;
  assert.equal(why(a, "k", "b", 15_000n), null);
  assert.equal(why(a, "k", "b", 14_000n), null, "a cheaper route is fine");
  assert.equal(why(a, "k", "b", 15_001n), "costs_more");
  assert.equal(why(a, "other"), "unknown_approval", "another key cannot use it");
  assert.equal(why(null), "unknown_approval");
  assert.equal(why(a, "k", "c"), "different_request");
  assert.equal(why({ ...a, status: "pending" }), "waiting");
  assert.equal(why({ ...a, status: "pending" }, "k", "c"), "different_request");
  assert.equal(why({ ...a, status: "denied" }), "denied_by_owner");
  assert.equal(why({ ...a, used_at: 900 }), "already_used");
  assert.equal(why(a, "k", "b", 1n, 2_000), "not_used_in_time");
  assert.equal(why({ ...a, status: "pending" }, "k", "b", 1n, 2_000), "not_approved_in_time");
  const err = approvalInvalid("apr_1", approvalProblem({ ...a, status: "pending" }, "k", "b", 1n, 2_000)!);
  assert.deepEqual([err.status, err.code, err.extra.reason], [403, "approval_invalid", "not_approved_in_time"]);
  assert.match(err.message, /not approved in time.*without x-cusp-approval to ask again/);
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

test("an allowance covers requests the key would have to ask for, counts what is in flight, and never lifts a cap", async () => {
  let now = 1_798_000_000_000;
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => now });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const caps = { dailyMicro: "1000000", key: "k1", keyNeedsAllowance: true };
  const spend = async () => (await core.keySpend(["k1"])).k1!.allowance;
  assert.equal(code(await core.hold("0", "100", null, { caps })), "approval_required", "without one the owner is asked");
  await core.setKeyState("k1", { allowance: { id: "A", amountMicro: "1000", usedMicro: "0", createdAt: now, expiresAt: now + 60_000 } });

  // Together these would pass 1000, so only those that fit are let through.
  const together = await Promise.all(["1", "2", "3"].map((id) => core.hold(id, "400", null, { caps })));
  assert.deepEqual(together.map(code), ["ok", "ok", "approval_required"]);
  assert.equal((await spend())!.leftMicro, "200");
  assert.equal(code(await core.hold("other", "10", null, { caps: { ...caps, key: "k2" } })), "approval_required", "another key does not share it");
  assert.equal(code(await core.hold("small", "400", null, { caps: { dailyMicro: "1000000", key: "k1" } })), "ok", "a request that needs no approval does not draw on it");
  assert.equal((await spend())!.leftMicro, "200");

  await core.capture("1", "150");
  await core.release("2");
  assert.deepEqual([(await spend())!.usedMicro, (await spend())!.leftMicro], ["150", "850"], "billed, not held, is what counts; a released hold is given back");

  // The caps come after it and still refuse.
  assert.equal(code(await core.hold("4", "800", null, { caps: { ...caps, keyDailyMicro: "600" } })), "key_cap");
  assert.equal(code(await core.hold("5", "800", null, { caps: { ...caps, keyTotalMicro: "600" } })), "key_total_cap");
  assert.equal((await spend())!.leftMicro, "850", "a request a cap refused does not draw on it");

  // A new allowance is not charged for a request that began under the old one.
  assert.equal(code(await core.hold("6", "300", null, { caps })), "ok");
  await core.setKeyState("k1", { allowance: { id: "B", amountMicro: "500", usedMicro: "0", createdAt: now, expiresAt: now + 60_000 } });
  await core.capture("6", "300");
  assert.deepEqual([(await spend())!.usedMicro, (await spend())!.leftMicro], ["0", "500"]);

  // Pausing the key beats it, and it survives the pause.
  await core.setKeyState("k1", { pausedAt: 5 });
  assert.equal(code(await core.hold("7", "10", null, { caps })), "agent_paused");
  await core.setKeyState("k1", { pausedAt: null });
  assert.equal(code(await core.hold("8", "10", null, { caps })), "ok");
  await core.capture("8", "10");

  // Over at its minute; a request already running is still billed.
  assert.equal(code(await core.hold("9", "100", null, { caps })), "ok");
  now += 60_000;
  assert.equal(await spend(), undefined);
  assert.equal(code(await core.hold("10", "10", null, { caps })), "approval_required");
  const last = await core.capture("9", "100");
  assert.equal(last.ok && last.billedMicro, "100");
});

test("ending an allowance takes effect at the next request", async () => {
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => 1_000 });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const caps = { key: "k1", keyNeedsAllowance: true };
  await core.setKeyState("k1", { allowance: { id: "A", amountMicro: "1000", usedMicro: "0", createdAt: 1_000, expiresAt: 9_000 } });
  assert.equal(code(await core.hold("1", "10", null, { caps })), "ok");
  await core.setKeyState("k1", { allowance: null });
  assert.equal(code(await core.hold("2", "10", null, { caps })), "approval_required");
});

test("a request paid from the agent's own channel draws on the same allowance, and one never settled stays counted in full", async () => {
  let now = 1_000;
  const core = new ChannelSessionCore(new MemoryStorage(), { now: () => now });
  await core.ensure("a");
  await core.grantStarter("1000000");
  const left = async () => (await core.keySpend(["k1"])).k1!.allowance?.leftMicro;
  const give = (id: string, amountMicro: string) => core.setKeyState("k1", { allowance: { id, amountMicro, usedMicro: "0", createdAt: now, expiresAt: now + 60_000 } });
  assert.equal((await core.drawAllowance("k1", "0", "10")).ok, false, "none running");
  await give("A", "1000");
  // Two ledgers at once: the channel's requests and the credits' cannot pass it together.
  const took = await Promise.all([core.drawAllowance("k1", "c1", "400"), core.hold("h1", "400", null, { caps: { key: "k1", keyNeedsAllowance: true } }), core.drawAllowance("k1", "c2", "400")]);
  assert.deepEqual(took.map((r) => r.ok), [true, true, false]);
  assert.equal(await left(), "200");
  assert.equal((await core.drawAllowance("k1", "c1", "400")).ok, true, "a replay takes nothing more");
  assert.equal(await left(), "200");
  await core.settleAllowance("k1", "c1", "150");
  await core.settleAllowance("k1", "c1", "150");
  assert.equal(await left(), "450", "charged once, at what was billed");
  assert.equal((await core.drawAllowance("k1", "c3", "100")).ok, true);
  await core.settleAllowance("k1", "c3", "0");
  assert.equal(await left(), "450", "nothing billed, nothing taken");
  assert.equal((await core.drawAllowance("k1", "lost", "300")).ok, true);
  now += 59_000;
  assert.equal(await left(), "150", "its result never came: still counted at the most it could cost");
  await give("B", "500");
  await core.settleAllowance("k1", "lost", "300");
  assert.equal(await left(), "500", "a new allowance is not charged for the old one's requests");
});
