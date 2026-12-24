/**
 * Spending rules on an API key, as the forms edit them and as the gateway takes them (api/src/keys/policy.ts): caps per
 * day and in total, allowed models, a price limit and a backup model. `outcome` says what the gateway would do with a
 * request under those rules, from the live catalogue; the gateway decides for real, request by request.
 */
import type { ApiModel, KeyRules } from "./api-types";
import { liveModels, spareModels } from "./live-model";

/** What a person types. Empty means no rule. Money is USDC; prices are USDC per 1M tokens, fees included. */
export interface RulesDraft {
  daily: string;
  total: string;
  allowed: string[];
  maxIn: string;
  maxOut: string;
  backup: string;
}

export const NO_RULES: RulesDraft = { daily: "", total: "", allowed: [], maxIn: "", maxOut: "", backup: "" };

export type RulesErrors = Partial<Record<"daily" | "total" | "maxIn" | "maxOut", string>>;

const MONEY = /^\d{1,6}(\.\d{1,6})?$/;

/** "0.25" to "250000", without floating point. */
export function toMicro(usdc: string): string {
  const [whole = "0", part = ""] = usdc.split(".");
  return (BigInt(whole || "0") * 1_000_000n + BigInt(part.padEnd(6, "0"))).toString();
}

export function fromMicroText(micro: string | null | undefined): string {
  if (!micro) return "";
  const n = BigInt(micro);
  const part = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${n / 1_000_000n}${part ? `.${part}` : ""}`;
}

/** The rules a draft stands for, and what is wrong with it. Nothing is sent while there is an error. */
export function readDraft(d: RulesDraft): { rules: KeyRules; errors: RulesErrors } {
  const errors: RulesErrors = {};
  const money = (field: "daily" | "total") => {
    const v = d[field].trim();
    if (!v) return null;
    if (MONEY.test(v) && Number(v) > 0) return toMicro(v);
    errors[field] = "An amount in USDC, such as 0.50";
    return null;
  };
  const price = (field: "maxIn" | "maxOut") => {
    const v = d[field].trim();
    if (!v) return null;
    if (MONEY.test(v) && Number(v) > 0) return Number(v);
    errors[field] = "A price in USDC, such as 0.30";
    return null;
  };
  const daily = money("daily");
  const total = money("total");
  const prompt = price("maxIn");
  const completion = price("maxOut");
  return {
    rules: {
      daily_cap_micro: daily,
      total_cap_micro: total,
      allowed_models: d.allowed.length ? d.allowed : null,
      max_price: prompt === null && completion === null ? null : { prompt, completion },
      backup_model: d.backup || null,
    },
    errors,
  };
}

export function draftOf(r: Partial<KeyRules>): RulesDraft {
  const price = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
  return { daily: fromMicroText(r.daily_cap_micro), total: fromMicroText(r.total_cap_micro), allowed: r.allowed_models ?? [], maxIn: price(r.max_price?.prompt), maxOut: price(r.max_price?.completion), backup: r.backup_model ?? "" };
}

/** Only the rules that are set: what a person reads in a config. */
export function setRules(r: KeyRules): Partial<KeyRules> {
  const price = r.max_price && Object.fromEntries(Object.entries(r.max_price).filter(([, v]) => v !== null));
  return {
    ...(r.daily_cap_micro ? { daily_cap_micro: r.daily_cap_micro } : {}),
    ...(r.total_cap_micro ? { total_cap_micro: r.total_cap_micro } : {}),
    ...(r.allowed_models ? { allowed_models: r.allowed_models } : {}),
    ...(price ? { max_price: price as KeyRules["max_price"] } : {}),
    ...(r.backup_model ? { backup_model: r.backup_model } : {}),
  };
}

/** "0.5" reads as 0.50; whole and longer amounts stay as they are. */
const amount = (micro: string) => fromMicroText(micro).replace(/^(\d+\.\d)$/, "$10");
const usd = (n: number) => `$${n}`;
export const priceLimitText = (p: NonNullable<KeyRules["max_price"]>): string => [p.prompt !== null && p.prompt !== undefined ? `${usd(p.prompt)} in` : "", p.completion !== null && p.completion !== undefined ? `${usd(p.completion)} out` : ""].filter(Boolean).join(", ");

/** The rules in words, one line each. */
export function rulesText(r: Partial<KeyRules>, nameOf: (id: string) => string = (id) => id): string[] {
  return [
    ...(r.daily_cap_micro ? [`${amount(r.daily_cap_micro)} USDC a day`] : []),
    ...(r.total_cap_micro ? [`${amount(r.total_cap_micro)} USDC in total`] : []),
    ...(r.allowed_models?.length ? [r.allowed_models.length === 1 ? `only ${nameOf(r.allowed_models[0]!)}` : `${r.allowed_models.length} models`] : []),
    ...(r.max_price ? [`at most ${priceLimitText(r.max_price)} per 1M`] : []),
    ...(r.backup_model ? [`backup ${nameOf(r.backup_model)}`] : []),
  ];
}

export type Outcome =
  | { kind: "answers" }
  /** Another model answers: the key's backup, or another allowed one. */
  | { kind: "falls_back"; to: string | null; why: "offline" | "price" }
  | { kind: "refused"; code: "model_not_allowed" | "price_above_key_limit" | "no_provider_available" };

type Row = Pick<ApiModel, "id" | "cusp">;

const within = (m: Row, max: KeyRules["max_price"]): boolean => {
  const over = (limit: number | null | undefined, price: string | null) => limit !== null && limit !== undefined && price !== null && Number(price) > limit;
  return !max || !(over(max.prompt, m.cusp.pricing.prompt) || over(max.completion, m.cusp.pricing.completion));
};

/** What a request naming `asked` gets under these rules, with the models live now. */
export function outcome(r: KeyRules, asked: string, models: readonly Row[]): Outcome {
  const { allowed_models: allowed, backup_model: backup, max_price: max } = r;
  const may = (id: string) => !allowed || allowed.includes(id) || id === backup;
  if (!may(asked)) return { kind: "refused", code: "model_not_allowed" };
  const live = liveModels(models).filter((m) => may(m.id));
  const mine = live.find((m) => m.id === asked);
  if (mine && within(mine, max)) return { kind: "answers" };
  const why = mine ? "price" : "offline";
  // Nothing stands in for a community model, and a community model stands in for nothing.
  const alone = models.find((m) => m.id === asked)?.cusp.community;
  const spare = alone ? [] : spareModels(live).filter((m) => (backup ? m.id === backup : m.id !== asked));
  const fits = spare.filter((m) => within(m, max));
  // With no backup set the gateway picks the closest model, so only a single candidate can be named here.
  if (fits.length) return { kind: "falls_back", to: fits.length === 1 ? fits[0]!.id : null, why };
  return { kind: "refused", code: mine || spare.length ? "price_above_key_limit" : "no_provider_available" };
}

const HASH = "#rules=";

/** A link to the keys page with these rules filled in. The rules ride in the fragment, so they never reach a server. */
export const rulesHref = (r: KeyRules): string => (Object.keys(setRules(r)).length ? `/app/keys${HASH}${encodeURIComponent(JSON.stringify(setRules(r)))}` : "/app/keys");

/** Rules from such a link, or null. Only known fields of the right shape are read; the gateway checks them again. */
export function rulesFromHash(hash: string): RulesDraft | null {
  if (!hash.startsWith(HASH)) return null;
  try {
    const v = JSON.parse(decodeURIComponent(hash.slice(HASH.length))) as Record<string, unknown>;
    const micro = (x: unknown) => (typeof x === "string" && /^\d{1,12}$/.test(x) ? x : null);
    const price = (x: unknown) => (typeof x === "number" && x > 0 && x < 1e6 ? x : null);
    const id = (x: unknown): x is string => typeof x === "string" && /^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(x) && x.length <= 200;
    const p = (v.max_price ?? {}) as Record<string, unknown>;
    return draftOf({
      daily_cap_micro: micro(v.daily_cap_micro),
      total_cap_micro: micro(v.total_cap_micro),
      allowed_models: Array.isArray(v.allowed_models) ? v.allowed_models.filter(id).slice(0, 64) : null,
      max_price: { prompt: price(p.prompt), completion: price(p.completion) },
      backup_model: id(v.backup_model) ? v.backup_model : null,
    });
  } catch {
    return null;
  }
}
