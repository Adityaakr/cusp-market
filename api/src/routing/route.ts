/**
 * Provider routing: filter the live endpoints of a model by the buyer's `provider` preferences (OpenRouter's field
 * names, docs/spec.md section 10), then order them. Pure, so it is unit tested without Workers.
 */
import { displayPrice, type Fees, type OfferPrice } from "../pricing";

export const TIERS = ["signed", "metered", "audited", "re-executed", "upstream-attested"] as const;
export type Tier = (typeof TIERS)[number];
const TIER_RANK: Record<Tier, number> = { signed: 0, metered: 1, "upstream-attested": 1, audited: 2, "re-executed": 3 };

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
}

export interface RouteNeeds {
  tools: boolean;
  json: boolean;
  /** Prompt estimate plus max_tokens; endpoints with a smaller context are skipped. */
  contextNeeded: number;
  maxTokens: number;
}

export interface RouteResult {
  endpoints: Endpoint[];
  /** Why candidates were dropped, for the 503 message. */
  dropped: Record<string, number>;
}

/** max_price is in USD per 1M tokens (OpenRouter's unit); offers are micro-USDC per 1M. */
const usdPerM = (micro: bigint) => Number(micro) / 1e6;

export function routeEndpoints(all: Endpoint[], prefs: ProviderPrefs | undefined, needs: RouteNeeds, fees: Fees, rand: () => number = Math.random): RouteResult {
  const p = prefs ?? {};
  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
    return false;
  };
  const match = (e: Endpoint, names: string[]) => names.some((n) => n === e.provider || n.toLowerCase() === e.name.toLowerCase());

  const live = all.filter((e) => {
    if (e.status === "suspended" || e.status === "unregistered") return drop("not routable");
    if (e.inflight >= e.capacity) return drop("at capacity");
    if (p.only?.length && !match(e, p.only)) return drop("not in only");
    if (p.ignore?.length && match(e, p.ignore)) return drop("ignored");
    if (p.quantizations?.length && !p.quantizations.includes(e.quantization)) return drop("quantization");
    if (p.min_tier && TIER_RANK[e.tier] < TIER_RANK[p.min_tier]) return drop("tier");
    if (needs.contextNeeded > e.contextLength) return drop("context");
    if (needs.maxTokens > e.maxOutput) return drop("max output");
    if (needs.tools && !e.supports.tools) return drop("tools");
    if (needs.json && !e.supports.json) return drop("json");
    const shown = displayPrice(e.price, fees);
    if (p.max_price?.prompt !== undefined && usdPerM(shown.prompt) > p.max_price.prompt) return drop("max price");
    if (p.max_price?.completion !== undefined && usdPerM(shown.completion) > p.max_price.completion) return drop("max price");
    return true;
  });

  const blended = (e: Endpoint) => Number(e.price.priceIn) + 3 * Number(e.price.priceOut);
  let ordered: Endpoint[];
  if (p.sort === "price") ordered = [...live].sort((a, b) => blended(a) - blended(b) || b.scoreBps - a.scoreBps);
  else if (p.sort === "throughput") ordered = [...live].sort((a, b) => (b.tpsP50 ?? 0) - (a.tpsP50 ?? 0));
  else if (p.sort === "latency") ordered = [...live].sort((a, b) => (a.ttftP50Ms ?? 1e9) - (b.ttftP50Ms ?? 1e9));
  else ordered = weightedOrder(live, rand);

  if (p.order?.length) {
    const rank = (e: Endpoint) => {
      const i = p.order!.findIndex((n) => n === e.provider || n.toLowerCase() === e.name.toLowerCase());
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    ordered = [...ordered].sort((a, b) => rank(a) - rank(b));
  }
  if (p.allow_fallbacks === false) ordered = ordered.slice(0, 1);
  return { endpoints: ordered, dropped };
}

/**
 * Default order: a weighted draw without replacement. Weight is score × (cheapest blended price / price)², so cheap,
 * reliable endpoints get most traffic while others still get some (to keep their measurements fresh). Independent
 * operators win ties against CUSP's house nodes.
 */
export function weightedOrder(eps: Endpoint[], rand: () => number): Endpoint[] {
  if (eps.length <= 1) return [...eps];
  const blended = (e: Endpoint) => Math.max(1, Number(e.price.priceIn) + 3 * Number(e.price.priceOut));
  const cheapest = Math.min(...eps.map(blended));
  const pool = eps.map((e) => ({ e, w: Math.max(0.01, e.scoreBps / 10_000) * (cheapest / blended(e)) ** 2 * (e.operator === "independent" ? 1.25 : 1) * (1 - e.inflight / Math.max(1, e.capacity) / 2) }));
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
