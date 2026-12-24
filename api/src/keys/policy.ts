/**
 * Spending rules on an API key (docs/spec.md section 10, "Key rules"): a cap per day and in total, the models it may
 * use, the most it pays per 1M tokens, and a backup model. Only the owner's wallet session sets them, so an agent
 * holding the key cannot widen its own limits. The chat route enforces the model rules here; the account's ledger
 * object enforces the caps, where concurrent requests are serialised. Pure, so it is unit tested without Workers.
 */
import { communityIdProblem } from "@cusp/sdk/community";
import { z } from "zod";

import { CATALOG, findModel, type CatalogModel } from "../catalog/models";
import { ApiError } from "../errors";
import type { KeySpend } from "../payments/types";
import { displayPrice, type Fees } from "../pricing";
import { AUTO_MODEL, type AskedModels, type ModelChoice } from "../routing/models";
import type { ProviderPrefs } from "../routing/route";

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
}

/** The policy columns of `api_keys`. */
export interface PolicyRow {
  daily_cap_micro: string | null;
  total_cap_micro: string | null;
  allowed_models: string | null;
  max_price: string | null;
  backup_model: string | null;
}

export const POLICY_COLUMNS = "daily_cap_micro, total_cap_micro, allowed_models, max_price, backup_model";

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

/** The body of `POST /v1/keys` and `PATCH /v1/keys/{prefix}`. In a PATCH, a field left out stays and null clears it. */
export const keyBody = z.object({
  name: z.string().trim().max(1024).nullish(),
  daily_cap_micro: cap,
  total_cap_micro: cap,
  allowed_models: z.array(allowedId, "must be a list of model ids").min(1, "name at least one model, or send null to allow every model").max(64).transform((ids) => [...new Set(ids)]).nullish(),
  max_price: z.strictObject({ prompt: usd.nullish(), completion: usd.nullish() }, "must be { prompt, completion } in USD per 1M tokens").nullish(),
  backup_model: modelId.nullish(),
});
export type KeyBody = z.infer<typeof keyBody>;

const priceOf = (p: KeyBody["max_price"]): MaxPrice | null => {
  const out: MaxPrice = { ...(p?.prompt != null ? { prompt: p.prompt } : {}), ...(p?.completion != null ? { completion: p.completion } : {}) };
  return Object.keys(out).length ? out : null;
};

/** The columns a body sets, as stored. Only fields present in the body are returned. */
export function columnsOf(body: KeyBody): Partial<PolicyRow> {
  const out: Partial<PolicyRow> = {};
  if (body.daily_cap_micro !== undefined) out.daily_cap_micro = body.daily_cap_micro;
  if (body.total_cap_micro !== undefined) out.total_cap_micro = body.total_cap_micro;
  if (body.allowed_models !== undefined) out.allowed_models = body.allowed_models && JSON.stringify(body.allowed_models);
  if (body.max_price !== undefined) {
    const p = priceOf(body.max_price);
    out.max_price = p && JSON.stringify(p);
  }
  if (body.backup_model !== undefined) out.backup_model = body.backup_model;
  return out;
}

export function policyOf(r: PolicyRow): KeyPolicy {
  return {
    dailyCapMicro: r.daily_cap_micro,
    totalCapMicro: r.total_cap_micro,
    allowedModels: r.allowed_models ? (JSON.parse(r.allowed_models) as string[]) : null,
    maxPrice: r.max_price ? (JSON.parse(r.max_price) as MaxPrice) : null,
    backupModel: r.backup_model,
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
