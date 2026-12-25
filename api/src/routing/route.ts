/**
 * Provider routing: filter the live endpoints of a model by the buyer's `provider` preferences (OpenRouter's field
 * names, docs/spec.md section 10), then order them by expected completion time (expected.ts), prefix-cache affinity
 * and session stickiness (prefix.ts), price and reputation. Pure, so it is unit tested without Workers.
 */
import { displayPrice, type Fees, type OfferPrice } from "../pricing";
import { estimate, type Estimate } from "./expected";
import { cachedTokensFor, SESSION_DEPTH } from "./prefix";

export const TIERS = ["signed", "metered", "audited", "re-executed", "upstream-attested"] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_RANK: Record<Tier, number> = { signed: 0, metered: 1, "upstream-attested": 1, audited: 2, "re-executed": 3 };

export interface Endpoint {
  provider: string;
  /** The node's receipt key: one Durable Object per node connection. */
  signer: string;
  name: string;
  operator: "cusp" | "independent";
  model: string;
  manifestRoot: string;
  quantization: string;
  contextLength: number;
  maxOutput: number;
  supports: { tools: boolean; json: boolean; reasoning: boolean };
  price: OfferPrice;
  offerVersion: number;
  status: "registered" | "probation" | "active" | "suspended" | "unregistered";
  tier: Tier;
  scoreBps: number;
  capacity: number;
  inflight: number;
  ttftP50Ms: number | null;
  tpsP50: number | null;
  /** Gateway-measured prefill throughput, prompt tokens per second. */
  prefillTps?: number | null;
  /** Gateway-measured per-token decode gap on an idle node, ms. */
  decodeGapMs?: number | null;
  /** The node's phase (`phase` column): never routed while loading a model or draining. */
  nodeState?: "ready" | "loading" | "draining";
  /** Requests waiting in the node's own queue, when the node reports it. */
  queued?: number;
  /** KV cache in use, 0..1, from the node's engine stats; null when the engine does not report it. */
  kvUsage?: number | null;
  /** The verifier's standing (verifier/standing.ts): 1, a quarter while suspect or after a failed admission. */
  weight?: number;
  /** Set when the endpoint takes no traffic (a failing verifier flag, or the probation cap): the drop reason. */
  held?: string;
  /** An invited provider on probation that still needs its first requests and passes every check: preferred in a near tie. */
  starter?: boolean;
  /** On probation: the most that may be routed to its provider today. Each request reserves its hold against it first. */
  probationCapMicro?: string;
}

export interface ProviderPrefs {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allow_fallbacks?: boolean;
  sort?: "price" | "throughput" | "latency";
  max_price?: { prompt?: number; completion?: number };
  quantizations?: string[];
  require_parameters?: boolean;
  min_tier?: Tier;
  /** CUSP: soft latency targets. Endpoints expected to miss them are skipped while any endpoint meets them. */
  max_ttft_ms?: number;
  max_total_ms?: number;
  /** CUSP: race a second endpoint after the first is slow to its first token (budget-capped; docs/spec.md section 10). */
  hedge?: boolean;
}

export interface RouteNeeds {
  tools: boolean;
  json: boolean;
  /** Prompt estimate plus max_tokens; endpoints with a smaller context are skipped. */
  contextNeeded: number;
  maxTokens: number;
  /** max_tokens was not set: each endpoint then uses what it can (effectiveMaxTokens) instead of being skipped. */
  maxTokensDefault?: boolean;
  /** The gateway's prompt token estimate. */
  promptTokens?: number;
}

/** KV cache use at which a node takes no new request. */
export const KV_FULL = 0.97;
/** With no `max_tokens` set, an endpoint must have room for at least this many output tokens after the prompt. */
export const MIN_DEFAULT_OUTPUT = 256;

/**
 * The max_tokens an endpoint is sent: the buyer's, or the default clamped to what the endpoint can output and to the
 * context left after the prompt (a node with a 4,096-token context can still answer a short prompt).
 */
export function effectiveMaxTokens(needs: Pick<RouteNeeds, "maxTokens" | "maxTokensDefault"> & { contextNeeded?: number }, e: { maxOutput: number; contextLength: number }): number {
  if (!needs.maxTokensDefault) return needs.maxTokens;
  const room = needs.contextNeeded === undefined ? Infinity : e.contextLength - (needs.contextNeeded - needs.maxTokens);
  return Math.max(1, Math.min(needs.maxTokens, e.maxOutput, Math.max(room, MIN_DEFAULT_OUTPUT)));
}

export interface RouteHints {
  /** Deepest prefix-index depth each signer matched (prefix.ts); SESSION_DEPTH for the buyer's session. */
  cachedDepth?: Map<string, number>;
}

export interface RouteResult {
  endpoints: Endpoint[];
  /** Why candidates were dropped, for the 503 message. */
  dropped: Record<string, number>;
  /** Expected timing per routed signer. */
  estimates: Map<string, Estimate>;
}

/** A prefix or session hit wins when its expected total is within this factor of the fastest endpoint. */
export const AFFINITY_SLACK = 1.25;
export const SESSION_SLACK = 1.5;

/**
 * What a buyer should expect to wait for the first token on an endpoint: its measured median or the estimate for this
 * prompt, whichever is longer. A node can prefill fast and still start slowly (a queue in its engine, a cold model),
 * and only its measured times show that. An endpoint nobody has measured is taken to be as fast as its peers' middle
 * one, so a new node neither wins nor loses the draw for being new.
 */
export function firstTokenMs(eps: Endpoint[], est: (e: Endpoint) => Estimate): Map<string, number> {
  const seen = eps.filter((e) => e.ttftP50Ms !== null && e.ttftP50Ms > 0).map((e) => Math.max(e.ttftP50Ms!, est(e).ttftMs)).sort((a, b) => a - b);
  const typical = seen.length ? seen[Math.floor((seen.length - 1) / 2)]! : 0;
  return new Map(eps.map((e) => [e.signer, Math.max(1, est(e).ttftMs, e.ttftP50Ms && e.ttftP50Ms > 0 ? e.ttftP50Ms : typical)]));
}

/** max_price is in USD per 1M tokens (OpenRouter's unit); offers are micro-USDC per 1M. */
const usdPerM = (micro: bigint) => Number(micro) / 1e6;

export function routeEndpoints(all: Endpoint[], prefs: ProviderPrefs | undefined, needs: RouteNeeds, fees: Fees, rand: () => number = Math.random, hints: RouteHints = {}): RouteResult {
  const p = prefs ?? {};
  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
    return false;
  };
  const match = (e: Endpoint, names: string[]) => names.some((n) => n === e.provider || n.toLowerCase() === e.name.toLowerCase());

  const busy: Endpoint[] = [];
  const live = all.filter((e) => {
    if (e.status === "suspended" || e.status === "unregistered") return drop("not routable");
    if (e.held) return drop(e.held);
    if (e.nodeState === "loading") return drop("loading");
    if (e.nodeState === "draining") return drop("draining");
    if (p.only?.length && !match(e, p.only)) return drop("not in only");
    if (p.ignore?.length && match(e, p.ignore)) return drop("ignored");
    if (p.quantizations?.length && !p.quantizations.includes(e.quantization)) return drop("quantization");
    if (p.min_tier && TIER_RANK[e.tier] < TIER_RANK[p.min_tier]) return drop("tier");
    const mt = effectiveMaxTokens(needs, e);
    if (needs.contextNeeded - needs.maxTokens + mt > e.contextLength) return drop("context");
    if (mt > e.maxOutput) return drop("max output");
    if (needs.tools && !e.supports.tools) return drop("tools");
    if (needs.json && !e.supports.json) return drop("json");
    const shown = displayPrice(e.price, fees);
    if (p.max_price?.prompt !== undefined && usdPerM(shown.prompt) > p.max_price.prompt) return drop("max price");
    if (p.max_price?.completion !== undefined && usdPerM(shown.completion) > p.max_price.completion) return drop("max price");
    // Busy: every slot in use, or a nearly full KV cache that would queue or preempt a new request. The directory's
    // figures are up to a couple of seconds old, so a busy node stays a last resort (below).
    if (e.inflight >= e.capacity || (e.kvUsage !== undefined && e.kvUsage !== null && e.kvUsage >= KV_FULL)) {
      busy.push(e);
      return drop("at capacity");
    }
    return true;
  });
  // Nothing free: try the busy nodes, least loaded first. A slot may have opened since they last reported; the node's
  // object answers a retryable "node_busy" when it has not.
  if (!live.length && busy.length) live.push(...[...busy].sort((a, b) => a.inflight / Math.max(1, a.capacity) - b.inflight / Math.max(1, b.capacity)));

  const depth = (e: Endpoint) => hints.cachedDepth?.get(e.signer) ?? 0;
  const promptTokens = needs.promptTokens ?? Math.max(0, needs.contextNeeded - needs.maxTokens);
  const estimates = new Map<string, Estimate>();
  for (const e of live) {
    estimates.set(e.signer, estimate({ capacity: e.capacity, inflight: e.inflight, queued: e.queued ?? 0, prefillTps: e.prefillTps ?? null, decodeGapMs: e.decodeGapMs ?? null, ttftP50Ms: e.ttftP50Ms, tpsP50: e.tpsP50 }, { promptTokens, cachedTokens: cachedTokensFor(depth(e), promptTokens), maxTokens: effectiveMaxTokens(needs, e) }));
  }
  const est = (e: Endpoint) => estimates.get(e.signer)!;

  // Soft service-level targets: keep only the endpoints expected to meet them, unless none does.
  let pool = live;
  if (p.max_ttft_ms !== undefined || p.max_total_ms !== undefined) {
    const meets = live.filter((e) => (p.max_ttft_ms === undefined || est(e).ttftMs <= p.max_ttft_ms) && (p.max_total_ms === undefined || est(e).totalMs <= p.max_total_ms));
    if (meets.length) {
      dropped["slo"] = live.length - meets.length;
      pool = meets;
    }
  }

  const blended = (e: Endpoint) => Number(e.price.priceIn) + 3 * Number(e.price.priceOut);
  let ordered: Endpoint[];
  if (p.sort === "price") ordered = [...pool].sort((a, b) => blended(a) - blended(b) || reputation(b) - reputation(a));
  else if (p.sort === "throughput") ordered = [...pool].sort((a, b) => est(a).decodeMs - est(b).decodeMs);
  else if (p.sort === "latency") {
    const first = firstTokenMs(pool, est);
    ordered = [...pool].sort((a, b) => first.get(a.signer)! - first.get(b.signer)! || est(a).ttftMs - est(b).ttftMs);
  }
  else ordered = affinityOrder(pool, est, depth, rand);

  if (p.order?.length) {
    const rank = (e: Endpoint) => {
      const i = p.order!.findIndex((n) => n === e.provider || n.toLowerCase() === e.name.toLowerCase());
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    ordered = [...ordered].sort((a, b) => rank(a) - rank(b));
  }
  if (p.allow_fallbacks === false) ordered = ordered.slice(0, 1);
  return { endpoints: ordered, dropped, estimates };
}

/**
 * Default order. The buyer's session node comes first while it is within SESSION_SLACK of the fastest endpoint; then
 * endpoints that hold the prompt's prefix, deepest first, while within AFFINITY_SLACK (a deep queue erases the saving,
 * and the estimate already credits the cached tokens); the rest by a weighted draw that favours fast, cheap, reliable
 * endpoints. Affinity is deterministic so a fan-out burst lands on the same node.
 */
export function affinityOrder(eps: Endpoint[], est: (e: Endpoint) => Estimate, depth: (e: Endpoint) => number, rand: () => number): Endpoint[] {
  if (eps.length <= 1) return [...eps];
  const fastest = Math.min(...eps.map((e) => est(e).totalMs));
  const sticky = eps.filter((e) => depth(e) >= SESSION_DEPTH && est(e).totalMs <= fastest * SESSION_SLACK);
  const warm = eps
    .filter((e) => !sticky.includes(e) && depth(e) > 0 && depth(e) < SESSION_DEPTH && est(e).totalMs <= fastest * AFFINITY_SLACK)
    .sort((a, b) => depth(b) - depth(a) || est(a).totalMs - est(b).totalMs);
  const rest = eps.filter((e) => !sticky.includes(e) && !warm.includes(e));
  const first = firstTokenMs(eps, est);
  const soonest = Math.min(...first.values());
  // First-token time counts squared: twice as slow to start is a quarter of the traffic, before the total is counted.
  return [...sticky, ...warm, ...weightedOrder(rest, rand, (e) => (fastest / Math.max(1, est(e).totalMs)) * (soonest / first.get(e.signer)!) ** 2)];
}

/**
 * How far an invited provider's first requests are favoured in the draw (api/src/referrals): the same small lead an
 * independent operator has over a house node. It only tips a near tie: a held endpoint is dropped before the draw, one
 * whose weight the verifier cut gets no lead, and the probation cap is reserved per request as for anyone.
 */
export const STARTER_WEIGHT = 1.25;

/** The least a slow endpoint's speed cuts its share to: it stays a backup that is still measured now and then. */
export const MIN_SPEED = 0.02;

/** Score times the verifier's standing weight (verifier/standing.ts). */
export const reputation = (e: Endpoint): number => Math.max(0.01, e.scoreBps / 10_000) * (e.weight ?? 1);

/**
 * A weighted draw without replacement. Weight is reputation (score × verifier standing) × (cheapest blended price / price)² × speed (fastest expected
 * total / this endpoint's, times the square of the same ratio for the first token), so the fastest healthy endpoint gets
 * most traffic and slower ones stand by as its backups, with enough requests to keep their measurements fresh. Independent operators win ties against CUSP's house nodes, and invited providers short of
 * their first requests win ties against the rest.
 */
export function weightedOrder(eps: Endpoint[], rand: () => number, speed: (e: Endpoint) => number = () => 1): Endpoint[] {
  if (eps.length <= 1) return [...eps];
  const blended = (e: Endpoint) => Math.max(1, Number(e.price.priceIn) + 3 * Number(e.price.priceOut));
  const cheapest = Math.min(...eps.map(blended));
  const pool = eps.map((e) => ({ e, w: reputation(e) * (cheapest / blended(e)) ** 2 * (e.operator === "independent" ? 1.25 : 1) * (e.starter && !e.held && (e.weight ?? 1) >= 1 ? STARTER_WEIGHT : 1) * (1 - e.inflight / Math.max(1, e.capacity) / 2) * Math.max(MIN_SPEED, speed(e)) }));
  const out: Endpoint[] = [];
  while (pool.length) {
    const total = pool.reduce((s, x) => s + x.w, 0);
    let r = rand() * total;
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= pool[i]!.w;
      if (r <= 0) break;
    }
    out.push(pool.splice(i, 1)[0]!.e);
  }
  return out;
}
