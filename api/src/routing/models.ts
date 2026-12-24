/**
 * Model routing: which models a request may be answered by, in what order (docs/spec.md section 10, "Model
 * fallback"). Provider routing within one model is route.ts. Pure, so it is unit tested without Workers.
 *
 *   1. the models the buyer named: `model`, then `models` in order (`cusp/auto` stands for the best live model);
 *   2. unless the buyer opted out, the API key's backup model when it has one, else every other live model, closest to
 *      the one asked for first.
 *
 * A community model (catalog/community.ts) answers only when named, and nothing stands in for one that is named first.
 *
 * A model is only a choice while one of its live endpoints can take this very request (context, tools, JSON mode, the
 * buyer's `provider` rules). The answer always names the model that produced it; `fallback_reason` says why it is not
 * the one asked for.
 */
import { CATALOG, findModel, type CatalogModel } from "../catalog/models";
import { retarget, type PreparedChat } from "../chat/prepare";
import { badRequest, notFound } from "../errors";
import type { Fees } from "../pricing";
import { KV_FULL, routeEndpoints, type Endpoint, type ProviderPrefs, type RouteResult } from "./route";

/** The model id that asks the gateway to choose. */
export const AUTO_MODEL = "cusp/auto";
/** Models a request may name in `model` and `models` together. */
export const MAX_MODELS = 10;

export interface AskedModels {
  /** Catalogue ids (or AUTO_MODEL) in the buyer's order, without repeats. */
  asked: string[];
  /** Whether a live model the buyer did not name may answer. */
  fallbacks: boolean;
}

const isAuto = (id: string) => ["cusp/auto", "auto"].includes(id.trim().toLowerCase());

/**
 * Read `model`, `models` and the opt-outs from a request body. An unknown id is an error, never skipped: a typo must
 * not turn into another model's answer.
 */
export function askedModels(raw: Record<string, unknown>, find: (id: string) => CatalogModel | undefined = findModel): AskedModels {
  const { model, models, fallbacks } = raw;
  if (models !== undefined && models !== null && !(Array.isArray(models) && models.every((m) => typeof m === "string"))) throw badRequest("invalid_models", "models must be an array of model ids");
  if (fallbacks !== undefined && fallbacks !== null && typeof fallbacks !== "boolean") throw badRequest("invalid_parameter", "fallbacks must be true or false");
  if (model !== undefined && model !== null && typeof model !== "string") throw badRequest("missing_model", "model must be a model id");
  const named = [...(model ? [model as string] : []), ...((models as string[] | null | undefined) ?? [])];
  if (!named.length) throw badRequest("missing_model", "model is required");
  if (named.length > MAX_MODELS) throw badRequest("invalid_models", `name at most ${MAX_MODELS} models`);
  const asked = named.map((id) => {
    if (isAuto(id)) return AUTO_MODEL;
    const m = find(id);
    if (!m) throw notFound("model_not_found", `unknown model ${id.slice(0, 100)}; see GET /v1/models`);
    return m.id;
  });
  const prefs = raw.provider as { allow_fallbacks?: unknown } | null | undefined;
  return { asked: [...new Set(asked)], fallbacks: fallbacks !== false && prefs?.allow_fallbacks !== false };
}

/** The largest `max_tokens` any model the buyer named accepts; a larger one is refused outright. */
export function maxOutputOf(asked: string[], catalog: CatalogModel[] = CATALOG): number {
  const named = asked.includes(AUTO_MODEL) ? catalog.filter((m) => !m.community || asked.includes(m.id)) : catalog.filter((m) => asked.includes(m.id));
  return Math.max(...named.map((m) => m.maxOutput));
}

export interface ModelChoice {
  model: CatalogModel;
  /** The request as this model receives it (its id and `max_tokens`). */
  prep: PreparedChat;
  routed: RouteResult;
}

export interface ModelPlan {
  /** Models to try, in order. */
  choices: ModelChoice[];
  /** Why each named model is not a choice, by id. */
  skipped: Map<string, string>;
}

/** Below this explicit `max_tokens`, a model that thinks first may spend the whole answer on hidden reasoning. */
const SHORT_ANSWER = 1024;

const blended = (e: Endpoint) => Math.max(1, Number(e.price.priceIn) + 3 * Number(e.price.priceOut));
const busy = (e: Endpoint) => e.inflight >= e.capacity || (e.kvUsage ?? 0) >= KV_FULL;

/**
 * How good a choice is when the buyer left the model to CUSP: its best endpoint's reputation × √(model size) ÷ price.
 * Price alone would always pick the smallest model. `sort` replaces it with what the buyer asked for.
 */
export function modelScore(c: ModelChoice, prefs: ProviderPrefs | undefined): number {
  return Math.max(
    ...c.routed.endpoints.map((e) => {
      const est = c.routed.estimates.get(e.signer);
      const room = busy(e) ? 0.1 : 1;
      if (prefs?.sort === "price") return room / blended(e);
      if (prefs?.sort === "latency") return room / Math.max(1, est?.ttftMs ?? 1e6);
      if (prefs?.sort === "throughput") return room / Math.max(1, est?.decodeMs ?? 1e6);
      const thinksTooLong = e.supports.reasoning && !c.prep.needs.maxTokensDefault && c.prep.needs.maxTokens < SHORT_ANSWER;
      return ((room * Math.max(0.01, e.scoreBps / 10_000) * Math.sqrt(c.model.paramsB)) / blended(e)) * (thinksTooLong ? 0.25 : 1);
    }),
  );
}

const sizeClass = (m: CatalogModel) => (m.paramsB < 14 ? 0 : m.paramsB < 45 ? 1 : 2);

/** 0: same family; 1: same size class; 2: anything else. */
function distance(from: CatalogModel, to: CatalogModel): number {
  return from.family === to.family ? 0 : sizeClass(from) === sizeClass(to) ? 1 : 2;
}

/** Order models by closeness to `from` (when the buyer named one), then by score. */
export function rankChoices(choices: ModelChoice[], prefs: ProviderPrefs | undefined, from?: CatalogModel): ModelChoice[] {
  const apart = (m: CatalogModel) => Math.abs(Math.log(m.paramsB / from!.paramsB));
  return choices
    .map((c) => ({ c, d: from ? distance(from, c.model) : 0, s: modelScore(c, prefs) }))
    .sort((a, b) => a.d - b.d || (from && a.d === 0 ? apart(a.c.model) - apart(b.c.model) : 0) || b.s - a.s)
    .map((x) => x.c);
}

export interface PlanInput {
  asked: AskedModels;
  prep: PreparedChat;
  /** Live endpoints of every model. */
  endpoints: Endpoint[];
  fees: Fees;
  /** The models that may answer at all (an API key's allowed models). */
  catalog?: CatalogModel[];
  /** The API key's backup model: the only fallback when set. */
  backup?: string | null;
}

export function planModels({ asked, prep, endpoints, fees, catalog = CATALOG, backup }: PlanInput): ModelPlan {
  const skipped = new Map<string, string>();
  const choices: ModelChoice[] = [];
  const seen = new Set<string>();
  const consider = (model: CatalogModel): ModelChoice | null => {
    seen.add(model.id);
    const mine = endpoints.filter((e) => e.model === model.id);
    const p = retarget(prep, model);
    if (!mine.length) skipped.set(model.id, "no live provider");
    else if (!p) skipped.set(model.id, `max_tokens is above its ${model.maxOutput}`);
    else {
      const routed = routeEndpoints(mine, prep.prefs, { ...p.needs, promptTokens: p.promptEstimate }, fees);
      if (routed.endpoints.length) return { model, prep: p, routed };
      skipped.set(model.id, Object.entries(routed.dropped).map(([k, n]) => `${n} ${k}`).join(", "));
    }
    return null;
  };
  const named = asked.asked.flatMap((id) => catalog.find((m) => m.id === id) ?? []);
  const rest = (from?: CatalogModel) => {
    // A model named later in `models` keeps its own place.
    const open = catalog.filter((m) => !m.community && !seen.has(m.id) && !named.includes(m));
    choices.push(...rankChoices(open.flatMap((m) => consider(m) ?? []), prep.prefs, from));
  };
  for (const id of asked.asked) {
    if (id === AUTO_MODEL) rest();
    else {
      const c = consider(named.find((m) => m.id === id)!);
      if (c) choices.push(c);
    }
  }
  // Nothing stands in for a community model, not even the key's backup.
  if (asked.fallbacks && !named[0]?.community) {
    const spare = backup ? catalog.find((m) => m.id === backup) : undefined;
    if (!spare) rest(named[0]);
    else if (!seen.has(spare.id)) {
      const c = consider(spare);
      if (c) choices.push(c);
    }
  }
  return { choices, skipped };
}

/** The models to try: the first `max`, keeping the backup model in reach when more were named. */
export function firstChoices(choices: ModelChoice[], max: number, backup?: string | null): ModelChoice[] {
  const at = backup ? choices.findIndex((c) => c.model.id === backup) : -1;
  return at < max ? choices.slice(0, max) : [...choices.slice(0, max - 1), choices[at]!];
}

/** Why the model asked for did not answer, in a sentence a person can read. `code` is set when its providers failed. */
export function fallbackReason(requested: string, skipped: Map<string, string>, code?: string): string {
  const why = skipped.get(requested);
  if (why === "no live provider") return `${requested} has no live provider right now`;
  if (why) return `no live ${requested} provider can take this request (${why})`;
  return `no ${requested} provider answered${code ? ` (${code})` : ""}`;
}
