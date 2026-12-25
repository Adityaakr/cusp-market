/**
 * The agent wallet rules beyond a key's caps, models and price (docs/agent-wallets.md): a per-request cap, an approval
 * threshold, a rate limit, an expiry, a minimum tier and allowed providers. As the /app/agents form edits them and as
 * the gateway takes them; the gateway enforces them, request by request. Also the refusal codes in words.
 */
import type { AgentRules, ApiKeyRow, KeyRules } from "./api-types";
import { fromMicroText, priceLimitText, toMicro } from "./key-rules";

export const TIERS = ["signed", "metered", "audited", "re-executed"] as const;

/** What a person types. Empty means no rule. Money is USDC. */
export interface AgentDraft {
  perRequest: string;
  approvalAbove: string;
  ratePerMin: string;
  /** yyyy-mm-dd, the last day the agent may spend (it stops at 00:00 UTC the next day). */
  expires: string;
  minTier: string;
  /** Provider names or ids, separated by commas. */
  providers: string;
}

export const NO_AGENT_RULES: AgentDraft = { perRequest: "", approvalAbove: "", ratePerMin: "", expires: "", minTier: "", providers: "" };

export type AgentErrors = Partial<Record<keyof AgentDraft, string>>;

const MONEY = /^\d{1,6}(\.\d{1,6})?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** The rules a draft stands for, and what is wrong with it. `now` decides whether an expiry is in the past. */
export function readAgentDraft(d: AgentDraft, now = Date.now()): { rules: AgentRules; errors: AgentErrors } {
  const errors: AgentErrors = {};
  const money = (field: "perRequest" | "approvalAbove") => {
    const v = d[field].trim();
    if (!v) return null;
    if (MONEY.test(v) && Number(v) > 0) return toMicro(v);
    errors[field] = "An amount in USDC, such as 0.05";
    return null;
  };
  const rate = d.ratePerMin.trim();
  const ratePerMin = rate ? Number(rate) : null;
  if (rate && !(Number.isInteger(ratePerMin) && ratePerMin! >= 1 && ratePerMin! <= 600)) errors.ratePerMin = "A whole number from 1 to 600";
  let expiresAt: number | null = null;
  const day = d.expires.trim();
  if (day) {
    const t = DAY.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
    if (Number.isNaN(t)) errors.expires = "A date, such as 2027-01-31";
    else if (t + DAY_MS <= now) errors.expires = "A day from today on";
    else expiresAt = t + DAY_MS;
  }
  const providers = [...new Set(d.providers.split(",").map((p) => p.trim()).filter(Boolean))];
  if (providers.some((p) => p.length > 100)) errors.providers = "Names or ids of at most 100 characters";
  const minTier = (TIERS as readonly string[]).includes(d.minTier) ? (d.minTier as AgentRules["min_tier"]) : null;
  return {
    rules: {
      request_cap_micro: money("perRequest"),
      approval_above_micro: money("approvalAbove"),
      rate_limit_per_min: errors.ratePerMin ? null : ratePerMin,
      expires_at: expiresAt,
      min_tier: minTier,
      allowed_providers: providers.length ? providers : null,
    },
    errors,
  };
}

export function agentDraftOf(r: Partial<AgentRules>): AgentDraft {
  return {
    perRequest: fromMicroText(r.request_cap_micro),
    approvalAbove: fromMicroText(r.approval_above_micro),
    ratePerMin: r.rate_limit_per_min ? String(r.rate_limit_per_min) : "",
    // The stored moment is 00:00 UTC after the last day.
    expires: r.expires_at ? new Date(r.expires_at - DAY_MS).toISOString().slice(0, 10) : "",
    minTier: r.min_tier ?? "",
    providers: (r.allowed_providers ?? []).join(", "),
  };
}

const amount = (micro: string) => fromMicroText(micro).replace(/^(\d+\.\d)$/, "$10");

/** One rule as a short label. `names` spells out a count, for when there is room. */
export interface RuleChip {
  label: string;
  value: string;
  names?: string;
}

/** Every rule of an agent as short labels, the budget first. */
export function ruleChips(r: Partial<KeyRules> & Partial<AgentRules>, nameOf: (id: string) => string = (id) => id): RuleChip[] {
  const money = (label: string, micro: string | null | undefined): RuleChip[] => (micro ? [{ label, value: `${amount(micro)} USDC` }] : []);
  const list = (label: string, xs: string[] | null | undefined): RuleChip[] =>
    !xs?.length ? [] : xs.length === 1 ? [{ label, value: xs[0]! }] : [{ label: `${label}s`, value: String(xs.length), names: xs.join(", ") }];
  return [
    ...money("Daily", r.daily_cap_micro),
    ...money("Total", r.total_cap_micro),
    ...money("Per request", r.request_cap_micro),
    ...money("Approval above", r.approval_above_micro),
    ...(r.rate_limit_per_min ? [{ label: "Rate", value: `${r.rate_limit_per_min}/min` }] : []),
    ...list("Model", r.allowed_models?.map(nameOf)),
    ...(r.min_tier ? [{ label: "Tier", value: r.min_tier === "re-executed" ? r.min_tier : `${r.min_tier}+` }] : []),
    ...list("Provider", r.allowed_providers),
    ...(r.max_price ? [{ label: "Price up to", value: `${priceLimitText(r.max_price)} per 1M` }] : []),
    ...(r.backup_model ? [{ label: "Backup", value: nameOf(r.backup_model) }] : []),
    ...(r.expires_at ? [{ label: "Until", value: new Date(r.expires_at - DAY_MS).toISOString().slice(0, 10) }] : []),
  ];
}

/** The same rules as one sentence, for the person setting them. */
export function rulesSentence(r: Partial<KeyRules> & Partial<AgentRules>, nameOf: (id: string) => string = (id) => id): string {
  const usdc = (micro: string) => `${amount(micro)} USDC`;
  const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
  const caps = [r.daily_cap_micro ? `${usdc(r.daily_cap_micro)} a day` : "", r.total_cap_micro ? `${usdc(r.total_cap_micro)} in total` : "", r.request_cap_micro ? `${usdc(r.request_cap_micro)} a request` : ""].filter(Boolean);
  const parts = [
    caps.length ? `spends up to ${list(caps)}` : "has no spending cap, so it can use all your credits",
    r.approval_above_micro ? `asks you above ${usdc(r.approval_above_micro)}` : "",
    r.allowed_models?.length ? `uses only ${list(r.allowed_models.map(nameOf))}` : "may use any model",
    r.max_price ? `pays at most ${priceLimitText(r.max_price)} per 1M tokens` : "",
    r.backup_model ? `falls back to ${nameOf(r.backup_model)}` : "",
    r.rate_limit_per_min ? `sends up to ${r.rate_limit_per_min} ${r.rate_limit_per_min === 1 ? "request" : "requests"} a minute` : "",
    r.min_tier ? `needs the ${r.min_tier} tier${r.min_tier === "re-executed" ? "" : " or above"}` : "",
    r.allowed_providers?.length ? `buys only from ${list(r.allowed_providers)}` : "",
    r.expires_at ? `stops after ${new Date(r.expires_at - DAY_MS).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}` : "",
  ].filter(Boolean);
  const text = parts.join("; ");
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

export type AgentState = "running" | "paused" | "expired" | "stopped" | "revoked" | "held";

/** Whether an agent can spend now, as its owner reads it. */
export function agentState(k: Pick<ApiKeyRow, "revoked_at" | "paused" | "expires_at"> & { onchain?: { state: string } | null }, stoppedAt: number | null, now: number): AgentState {
  if (k.revoked_at || k.onchain?.state === "revoked") return "revoked";
  if (stoppedAt) return "stopped";
  if (k.paused) return "paused";
  if (k.expires_at && now >= k.expires_at) return "expired";
  // Its rules changed and are not signed on Solana yet: every request is refused until they are.
  if (k.onchain?.state === "policy_hash_mismatch") return "held";
  return "running";
}

/** A refusal code in a few words, for the spend log. */
export const REFUSAL_WORDS: Record<string, string> = {
  agent_revoked: "Key revoked",
  agents_stopped: "All agents stopped",
  agent_paused: "Paused",
  agent_expired: "Expired",
  model_not_allowed: "Model not allowed",
  provider_not_allowed: "Provider not allowed",
  tier_not_allowed: "Tier too low",
  price_above_key_limit: "Over the price limit",
  request_cap: "Over the per-request cap",
  approval_required: "Waiting for your approval",
  approval_invalid: "Approval not usable",
  agent_rate_limit: "Over the rate limit",
  key_total_cap: "Total cap reached",
  key_spend_cap: "Daily cap reached",
  daily_spend_cap: "Account's daily cap reached",
  insufficient_balance: "Credits ran out",
  policy_hash_mismatch: "Rules not signed on chain",
  agent_not_registered: "Not registered on chain",
  agent_owner_mismatch: "Another owner on chain",
  chain_unavailable: "Solana did not answer",
};
export const refusalWords = (code: string) => REFUSAL_WORDS[code] ?? code;
