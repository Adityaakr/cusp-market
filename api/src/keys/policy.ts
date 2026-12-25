/**
 * Spending rules on an API key, which make it an agent wallet (docs/agent-wallets.md; docs/spec.md section 10, "Key
 * rules"): caps per request, per day and in total, the models and providers it may use, the lowest verification tier,
 * the most it pays per 1M tokens, a backup model, a rate limit, an expiry, an approval threshold, and a pause. Only the
 * owner's wallet session sets them, so an agent holding the key cannot widen its own limits. The chat route enforces
 * the rules here before it routes or holds anything; the account's ledger object enforces the caps, the rate limit and
 * the pause, where concurrent requests are serialised. Pure, so it is unit tested without Workers.
 */
import { communityIdProblem } from "@cusp/sdk/community";
import { z } from "zod";

import { CATALOG, findModel, type CatalogModel } from "../catalog/models";
import { ApiError } from "../errors";
import type { KeySpend } from "../payments/types";
import { displayPrice, type Fees } from "../pricing";
import { AUTO_MODEL, type AskedModels, type ModelChoice } from "../routing/models";
import { TIERS, TIER_RANK, type Endpoint, type ProviderPrefs, type Tier } from "../routing/route";
import type { ApprovalReason, ApprovalRow } from "./approvals";

export interface MaxPrice {
  prompt?: number;
  completion?: number;
}

export interface KeyPolicy {
  dailyCapMicro: string | null;
  totalCapMicro: string | null;
  /** Catalogue and community ids; null for every model. */
  allowedModels: string[] | null;
  /** USD per 1M tokens, fees included. */
  maxPrice: MaxPrice | null;
  backupModel: string | null;
  /** The most one request may cost (its worst case), micro-USDC. */
  requestCapMicro?: string | null;
  /** Provider ids or names that may serve the key; null for every provider. */
  allowedProviders?: string[] | null;
  /** The lowest verification tier an endpoint may have. */
  minTier?: Tier | null;
  /** Requests the key may start per rolling minute. */
  ratePerMin?: number | null;
  /** Unix ms after which the key is refused. */
  expiresAt?: number | null;
  /** A request whose worst case is above this needs the owner's approval, micro-USDC. */
  approvalAboveMicro?: string | null;
  /** Unix ms since the owner paused the key; null while it runs. */
  pausedAt?: number | null;
}

/** The policy columns of `api_keys` (0018, 0021). The later ones are optional so a row read before 0021 still parses. */
export interface PolicyRow {
  daily_cap_micro: string | null;
  total_cap_micro: string | null;
  allowed_models: string | null;
  max_price: string | null;
  backup_model: string | null;
  request_cap_micro?: string | null;
  allowed_providers?: string | null;
  min_tier?: string | null;
  rate_limit_per_min?: number | null;
  expires_at?: number | null;
  approval_above_micro?: string | null;
  paused_at?: number | null;
}

/** Every policy column, in the order an INSERT binds them (`rowValues`). */
export const POLICY_COLUMN_LIST = [
  "daily_cap_micro",
  "total_cap_micro",
  "allowed_models",
  "max_price",
  "backup_model",
  "request_cap_micro",
  "allowed_providers",
  "min_tier",
  "rate_limit_per_min",
  "expires_at",
  "approval_above_micro",
  "paused_at",
] as const satisfies readonly (keyof PolicyRow)[];
export const POLICY_COLUMNS = POLICY_COLUMN_LIST.join(", ");

/** A key with no rules, as stored. */
export const EMPTY_ROW: Required<PolicyRow> = Object.fromEntries(POLICY_COLUMN_LIST.map((k) => [k, null])) as unknown as Required<PolicyRow>;

/** The values of `row` in POLICY_COLUMN_LIST order, for an INSERT. */
export const rowValues = (row: PolicyRow): (string | number | null)[] => POLICY_COLUMN_LIST.map((k) => row[k] ?? null);

const cap = z.string("must be micro-USDC as a string of digits").regex(/^[0-9]{1,12}$/, "must be micro-USDC as a string of digits").nullish();
const usd = z
  .union([z.number(), z.string().regex(/^\d{1,9}(\.\d{1,12})?$/).transform(Number)], "must be USD per 1M tokens")
  .refine((n) => Number.isFinite(n) && n >= 0 && n <= 1e9, "must be USD per 1M tokens, 0 or more");
const modelId = z.string("must be a model id").max(200).transform((id, ctx) => {
  const m = findModel(id);
  if (m) return m.id;
  ctx.addIssue({ code: "custom", message: `unknown model ${id.slice(0, 100)}; see GET /v1/models` });
  return z.NEVER;
});

/** An allowed model may also be a community one: the route checks that it exists. A backup may not, as nothing falls back to one. */
const allowedId = z.string("must be a model id").max(200).transform((id) => id.trim()).pipe(z.union([z.string().toLowerCase().refine((id) => communityIdProblem(id) === null), modelId]));

const providerId = z.string("must be a provider id or name").trim().min(1).max(100);
const msTime = z.number("must be unix milliseconds").int().min(1_600_000_000_000, "must be unix milliseconds").max(4_102_444_800_000, "must be unix milliseconds");

/** The body of `POST /v1/keys` and `PATCH /v1/keys/{prefix}`. In a PATCH, a field left out stays and null clears it. */
export const keyBody = z.object({
  name: z.string().trim().max(1024).nullish(),
  daily_cap_micro: cap,
  total_cap_micro: cap,
  allowed_models: z.array(allowedId, "must be a list of model ids").min(1, "name at least one model, or send null to allow every model").max(64).transform((ids) => [...new Set(ids)]).nullish(),
  max_price: z.strictObject({ prompt: usd.nullish(), completion: usd.nullish() }, "must be { prompt, completion } in USD per 1M tokens").nullish(),
  backup_model: modelId.nullish(),
  request_cap_micro: cap,
  allowed_providers: z.array(providerId, "must be a list of provider ids or names").min(1, "name at least one provider, or send null to allow every provider").max(64).transform((ids) => [...new Set(ids)]).nullish(),
  min_tier: z.enum(TIERS, `must be one of ${TIERS.join(", ")}`).nullish(),
  rate_limit_per_min: z.number("must be requests per minute").int().min(1, "must be 1 to 600 requests per minute").max(600, "must be 1 to 600 requests per minute").nullish(),
  expires_at: msTime.nullish(),
  approval_above_micro: cap,
  /** State, not a rule: true pauses the key at once, false resumes it. */
  paused: z.boolean("must be true or false").optional(),
});
export type KeyBody = z.infer<typeof keyBody>;

const priceOf = (p: KeyBody["max_price"]): MaxPrice | null => {
  const out: MaxPrice = { ...(p?.prompt != null ? { prompt: p.prompt } : {}), ...(p?.completion != null ? { completion: p.completion } : {}) };
  return Object.keys(out).length ? out : null;
};

/** The columns a body sets, as stored. Only fields present in the body are returned. `now` stamps a pause. */
export function columnsOf(body: KeyBody, now = Date.now()): Partial<PolicyRow> {
  const out: Partial<PolicyRow> = {};
  if (body.daily_cap_micro !== undefined) out.daily_cap_micro = body.daily_cap_micro;
  if (body.total_cap_micro !== undefined) out.total_cap_micro = body.total_cap_micro;
  if (body.allowed_models !== undefined) out.allowed_models = body.allowed_models && JSON.stringify(body.allowed_models);
  if (body.max_price !== undefined) {
    const p = priceOf(body.max_price);
    out.max_price = p && JSON.stringify(p);
  }
  if (body.backup_model !== undefined) out.backup_model = body.backup_model;
  if (body.request_cap_micro !== undefined) out.request_cap_micro = body.request_cap_micro;
  if (body.allowed_providers !== undefined) out.allowed_providers = body.allowed_providers && JSON.stringify(body.allowed_providers);
  if (body.min_tier !== undefined) out.min_tier = body.min_tier;
  if (body.rate_limit_per_min !== undefined) out.rate_limit_per_min = body.rate_limit_per_min;
  if (body.expires_at !== undefined) out.expires_at = body.expires_at;
  if (body.approval_above_micro !== undefined) out.approval_above_micro = body.approval_above_micro;
  if (body.paused !== undefined) out.paused_at = body.paused ? now : null;
  return out;
}

export function policyOf(r: PolicyRow): KeyPolicy {
  return {
    dailyCapMicro: r.daily_cap_micro,
    totalCapMicro: r.total_cap_micro,
    allowedModels: r.allowed_models ? (JSON.parse(r.allowed_models) as string[]) : null,
    maxPrice: r.max_price ? (JSON.parse(r.max_price) as MaxPrice) : null,
    backupModel: r.backup_model,
    requestCapMicro: r.request_cap_micro ?? null,
    allowedProviders: r.allowed_providers ? (JSON.parse(r.allowed_providers) as string[]) : null,
    minTier: (TIERS as readonly string[]).includes(r.min_tier ?? "") ? (r.min_tier as Tier) : null,
    ratePerMin: r.rate_limit_per_min ?? null,
    expiresAt: r.expires_at ?? null,
    approvalAboveMicro: r.approval_above_micro ?? null,
    pausedAt: r.paused_at ?? null,
  };
}

/** A key's rules as the API returns them; the same names `POST` and `PATCH` take. */
export function policyView(p: KeyPolicy) {
  return {
    daily_cap_micro: p.dailyCapMicro,
    total_cap_micro: p.totalCapMicro,
    allowed_models: p.allowedModels,
    max_price: p.maxPrice ? { prompt: p.maxPrice.prompt ?? null, completion: p.maxPrice.completion ?? null } : null,
    backup_model: p.backupModel,
    request_cap_micro: p.requestCapMicro ?? null,
    allowed_providers: p.allowedProviders ?? null,
    min_tier: p.minTier ?? null,
    rate_limit_per_min: p.ratePerMin ?? null,
    expires_at: p.expiresAt ?? null,
    approval_above_micro: p.approvalAboveMicro ?? null,
    paused: !!p.pausedAt,
    paused_at: p.pausedAt ?? null,
  };
}

/** What is left under a cap; null without one. */
export function leftMicro(capMicro: string | null | undefined, usedMicro: string | bigint): string | null {
  if (capMicro === null || capMicro === undefined) return null;
  const left = BigInt(capMicro) - BigInt(usedMicro);
  return (left > 0n ? left : 0n).toString();
}

/** The models a key may be answered by: the allowed ones and its backup. */
export function catalogFor(p: KeyPolicy | null, catalog: CatalogModel[] = CATALOG): CatalogModel[] {
  const allowed = p?.allowedModels;
  return allowed ? catalog.filter((m) => allowed.includes(m.id) || m.id === p.backupModel) : catalog;
}

const KEYS_PAGE = "https://cusp.fi/app/keys";
export const AGENTS_PAGE = "https://cusp.fi/app/agents";

/** Refuse a request that names a model the key may not use. `cusp/auto` is fine: it picks among the allowed ones. */
export function checkModels(p: KeyPolicy | null, asked: AskedModels): void {
  if (!p?.allowedModels) return;
  const allowed = [...new Set([...p.allowedModels, ...(p.backupModel ? [p.backupModel] : [])])];
  const not = asked.asked.find((id) => id !== AUTO_MODEL && !allowed.includes(id));
  if (not) throw new ApiError(403, "permission_error", "model_not_allowed", `this API key may not use ${not}. It allows ${allowed.join(", ")}; name one of those, or ${AUTO_MODEL} to pick among them. The key's owner can change this on ${KEYS_PAGE}`, { rule: "allowed_models", model: not, allowed_models: allowed });
}

const lower = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));

/** The request's `provider` rules with the key's price limit applied: the lower of the two binds. */
export function withKeyPrice(prefs: ProviderPrefs | undefined, max: MaxPrice | null | undefined): ProviderPrefs | undefined {
  if (!max) return prefs;
  const prompt = lower(prefs?.max_price?.prompt, max.prompt);
  const completion = lower(prefs?.max_price?.completion, max.completion);
  return { ...prefs, max_price: { ...(prompt !== undefined ? { prompt } : {}), ...(completion !== undefined ? { completion } : {}) } };
}

const usdText = (n: number) => `$${Number(n.toFixed(6))}`;
const priceText = (p: MaxPrice) => [p.prompt !== undefined ? `${usdText(p.prompt)} input` : "", p.completion !== undefined ? `${usdText(p.completion)} output` : ""].filter(Boolean).join(" and ");

/** The error when only the key's price limit is in the way. `without` is the plan with that limit lifted. */
export function priceError(max: MaxPrice, without: ModelChoice[], fees: Fees): ApiError {
  const offers = without.flatMap((c) =>
    c.routed.endpoints.map((e) => {
      const s = displayPrice(e.price, fees);
      return { model: c.model.id, prompt: Number(s.prompt) / 1e6, completion: Number(s.completion) / 1e6 };
    }),
  );
  const cheapest = offers.reduce((a, b) => (b.prompt + 3 * b.completion < a.prompt + 3 * a.completion ? b : a));
  return new ApiError(403, "permission_error", "price_above_key_limit", `every provider that could answer costs more than this API key allows (${priceText(max)} per 1M tokens). The cheapest is ${cheapest.model} at ${priceText(cheapest)}. The key's owner can raise the limit on ${KEYS_PAGE}`, { rule: "max_price", limit: max, cheapest });
}

/**
 * Usage headers for a request paid with a key: each cap it has and what is left under it. Until the cost is known (a
 * stream), the request's hold, the most it can cost, counts as spent.
 */
export function keyHeaders(p: KeyPolicy, spend: KeySpend, holdMicro: string, costMicro: string | null): Record<string, string> {
  const inFlight = BigInt(spend.heldMicro) - (costMicro === null ? 0n : BigInt(holdMicro) - BigInt(costMicro));
  const caps = [["daily", p.dailyCapMicro, spend.todayMicro], ["total", p.totalCapMicro, spend.totalMicro]] as const;
  return Object.fromEntries(
    caps.flatMap(([name, capMicro, spent]) => (capMicro === null ? [] : [[`cusp-key-${name}-cap-micro`, capMicro], [`cusp-key-${name}-left-micro`, leftMicro(capMicro, BigInt(spent) + inFlight)!]])),
  );
}

export const KEY_HEADERS = ["cusp-key-daily-cap-micro", "cusp-key-daily-left-micro", "cusp-key-total-cap-micro", "cusp-key-total-left-micro"];

/* ---------- agent wallet rules (docs/agent-wallets.md) ---------- */

const usdcText = (micro: string | bigint) => `${(Number(micro) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")} USDC`;

/**
 * Refuse a key that is stopped (the account's kill switch), paused or past its expiry. The account's ledger object checks
 * the first two again at the hold, so a change takes effect at once rather than after the key cache.
 */
export function checkState(p: KeyPolicy | null, now: number, stoppedAt: number | null = null): void {
  if (stoppedAt) throw new ApiError(403, "permission_error", "agents_stopped", `the owner stopped every agent of this account; nothing is spent until they resume them on ${AGENTS_PAGE}`, { rule: "agents_stopped", stopped_at: stoppedAt });
  if (!p) return;
  if (p.pausedAt) throw new ApiError(403, "permission_error", "agent_paused", `the owner paused this agent; nothing is spent until they resume it on ${AGENTS_PAGE}`, { rule: "paused", paused_at: p.pausedAt });
  if (p.expiresAt && now >= p.expiresAt) throw new ApiError(403, "permission_error", "agent_expired", `this agent's key expired at ${new Date(p.expiresAt).toISOString()}; the owner can extend it on ${AGENTS_PAGE}`, { rule: "expires_at", expires_at: p.expiresAt });
}

const providerMatch = (e: Endpoint, names: string[]) => names.some((n) => n === e.provider || n.toLowerCase() === e.name.toLowerCase());

/** Whether the key's provider and tier rules let `e` serve it. */
export function endpointAllowed(p: KeyPolicy | null, e: Endpoint): boolean {
  if (p?.allowedProviders && !providerMatch(e, p.allowedProviders)) return false;
  if (p?.minTier && TIER_RANK[e.tier] < TIER_RANK[p.minTier]) return false;
  return true;
}

/** The rules that narrow routing, as lifted one at a time to find which one is in the way. */
export type RoutingRule = "allowed_providers" | "min_tier" | "max_price";

/** The key with routing rules lifted. */
export function lift(p: KeyPolicy, rules: RoutingRule[]): KeyPolicy {
  return {
    ...p,
    ...(rules.includes("allowed_providers") ? { allowedProviders: null } : {}),
    ...(rules.includes("min_tier") ? { minTier: null } : {}),
    ...(rules.includes("max_price") ? { maxPrice: null } : {}),
  };
}

/** The routing rules the key has, in the order they are lifted. */
export const routingRules = (p: KeyPolicy | null): RoutingRule[] =>
  p ? ([p.allowedProviders ? "allowed_providers" : null, p.minTier ? "min_tier" : null, p.maxPrice ? "max_price" : null].filter(Boolean) as RoutingRule[]) : [];

/**
 * The error when nothing could serve the key, but lifting its routing rules in order would let something: the rule whose
 * lifting made the difference is named. `wouldServe(rules)` plans with those rules lifted and returns its choices.
 */
export function routingRuleError(p: KeyPolicy, endpoints: Endpoint[], wouldServe: (lifted: RoutingRule[]) => ModelChoice[], fees: Fees): ApiError | null {
  const rules = routingRules(p);
  for (let i = 1; i <= rules.length; i++) {
    const lifted = rules.slice(0, i);
    const choices = wouldServe(lifted);
    if (!choices.length) continue;
    const rule = lifted[lifted.length - 1]!;
    const models = [...new Set(choices.map((c) => c.model.id))];
    if (rule === "max_price") return priceError(p.maxPrice!, choices, fees);
    if (rule === "allowed_providers") {
      const live = [...new Set(endpoints.filter((e) => models.includes(e.model)).map((e) => e.name))];
      return new ApiError(403, "permission_error", "provider_not_allowed", `no provider this agent may use serves ${models.join(", ")} right now. It allows ${p.allowedProviders!.join(", ")}; live for this model: ${live.join(", ")}. The owner can change allowed_providers on ${AGENTS_PAGE}`, { rule, allowed_providers: p.allowedProviders, live_providers: live });
    }
    const best = endpoints.filter((e) => models.includes(e.model)).reduce<Tier | null>((b, e) => (b === null || TIER_RANK[e.tier] > TIER_RANK[b] ? e.tier : b), null);
    return new ApiError(403, "permission_error", "tier_not_allowed", `no endpoint at tier ${p.minTier} or above serves ${models.join(", ")} right now${best ? `; the best live tier is ${best}` : ""}. The owner can change min_tier on ${AGENTS_PAGE}`, { rule, min_tier: p.minTier, best_tier: best });
  }
  return null;
}

/** The request is over the key's per-request cap on every model and provider that could take it. */
export function requestCapError(capMicro: string, neededMicro: bigint): ApiError {
  return new ApiError(403, "permission_error", "request_cap", `this request may cost up to ${usdcText(neededMicro)}; this agent may spend at most ${usdcText(capMicro)} per request. Lower max_tokens or shorten the prompt, or the owner can raise request_cap_micro on ${AGENTS_PAGE}`, { rule: "request_cap_micro", cap_micro: capMicro, needed_micro: neededMicro.toString() });
}

/** How long an approval request stays usable, from when it was asked for. */
export const APPROVAL_TTL_MS = 60 * 60_000;
export const APPROVAL_HEADER = "x-cusp-approval";

export function approvalRequired(id: string, thresholdMicro: string, neededMicro: bigint, expiresAt: number): ApiError {
  return new ApiError(403, "permission_error", "approval_required", `this request may cost up to ${usdcText(neededMicro)}, above the ${usdcText(thresholdMicro)} this agent may spend without its owner's approval. Approval ${id} is waiting on ${AGENTS_PAGE}; poll GET /v1/approvals/${id}, then send the same body again with ${APPROVAL_HEADER}: ${id}`, { rule: "approval_above_micro", approval_id: id, threshold_micro: thresholdMicro, needed_micro: neededMicro.toString(), expires_at: expiresAt, approve_url: AGENTS_PAGE });
}

/** The approval a request named cannot be used for it. `reason` is for the agent to branch on, `status` for a person. */
export function approvalInvalid(id: string, p: ApprovalProblem): ApiError {
  const next = p.reason === "waiting" ? `Poll GET /v1/approvals/${id.slice(0, 40)} until it is approved` : `Send the request without ${APPROVAL_HEADER} to ask again`;
  return new ApiError(403, "permission_error", "approval_invalid", `approval ${id.slice(0, 40)} cannot be used for this request (${p.status}). ${next}`, { rule: "approval_above_micro", approval_id: id.slice(0, 40), status: p.status, reason: p.reason });
}

export interface ApprovalProblem {
  status: string;
  reason: ApprovalReason;
}

/** What is wrong with using the approval `a` now for `bodyHash` at a worst case of `neededMicro`; null when nothing is. */
export function approvalProblem(a: Pick<ApprovalRow, "key_hash" | "body_hash" | "needed_micro" | "status" | "used_at" | "expires_at"> | null, keyHash: string, bodyHash: string, neededMicro: bigint, now: number): ApprovalProblem | null {
  if (!a || a.key_hash !== keyHash) return { status: "unknown approval", reason: "unknown_approval" };
  if (a.used_at) return { status: "used", reason: "already_used" };
  if (a.status === "denied") return { status: "denied", reason: "denied_by_owner" };
  if (now >= a.expires_at) return a.status === "approved" ? { status: "expired: approved, but not used in time", reason: "not_used_in_time" } : { status: "expired: not approved in time", reason: "not_approved_in_time" };
  if (a.body_hash !== bodyHash) return { status: `${a.status === "approved" ? "approved" : "asked"} for a different request body`, reason: "different_request" };
  if (a.status !== "approved") return { status: a.status, reason: "waiting" };
  if (neededMicro > BigInt(a.needed_micro)) return { status: `approved up to ${a.needed_micro} micro-USDC, this request may cost ${neededMicro}`, reason: "costs_more" };
  return null;
}
