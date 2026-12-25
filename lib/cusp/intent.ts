/**
 * The command bar's plain-language parser (Cmd-K). Deterministic and local: it maps what the user typed to one of a
 * few actions and says how it read the request, so nothing happens that the user cannot see. Examples:
 *   "route Qwen3 8B under $0.2"        → playground on qwen/qwen3-8b with provider.max_price
 *   "fastest gpt-oss"                  → playground sorted by throughput
 *   "show my last receipts"            → /app/receipts
 *   "why did my node fail admission"   → the node's admission results
 *   "check receipt 01JF…"              → that receipt, checked in the browser
 */

export interface ModelRef {
  id: string;
  name: string;
}

export type Intent =
  | { kind: "route"; model: string; sort: "price" | "throughput" | "latency" | null; maxPrice: { prompt: number; completion: number } | null; minTier: string | null; read: string; href: string }
  | { kind: "go"; href: string; read: string }
  | { kind: "receipt"; id: string; href: string; read: string }
  | { kind: "none"; read: string };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Best catalogue match for a free-text model mention, or null. */
export function matchModel(text: string, models: ModelRef[]): ModelRef | null {
  const t = norm(text);
  let best: { m: ModelRef; score: number } | null = null;
  for (const m of models) {
    const slug = m.id.split("/")[1] ?? m.id;
    const keys = [norm(m.id), norm(slug), norm(m.name)];
    for (const k of keys) {
      if (k && t.includes(k)) {
        const score = k.length;
        if (!best || score > best.score) best = { m, score };
      }
    }
    // Family mention without the size ("gpt-oss", "gemma"): the slug before its size, or its first word.
    for (const family of [norm(slug.replace(/-[0-9.]+[bm]\b.*$/, "")), norm(slug.split("-")[0] ?? "")]) {
      if (!best && family.length >= 4 && t.includes(family)) best = { m, score: 1 };
    }
  }
  return best?.m ?? null;
}

/**
 * "$0.2", "0.2 usdc", "$0.001 per 1k", "$0.5/m". Prices in CUSP are per 1M tokens; a value marked per 1K or per
 * token is converted. Returns USDC per 1M tokens.
 */
export function parsePrice(text: string): { perM: number; read: string } | null {
  const m = text.match(/(?:under|below|max(?:imum)?|<|at most|cheaper than|less than)\s*\$?\s*([0-9]*\.?[0-9]+)\s*(usdc|usd|dollars?)?\s*(?:(?:per|\/)\s*(1k|k|1m|m|million|thousand|token|tok))?/i);
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return null;
  const unit = (m[3] ?? "").toLowerCase();
  const r = (x: number) => +x.toPrecision(12);
  if (unit === "token" || unit === "tok") return { perM: r(v * 1e6), read: `$${v} per token = $${r(v * 1e6)} per 1M tokens` };
  if (unit === "1k" || unit === "k" || unit === "thousand") return { perM: r(v * 1e3), read: `$${v} per 1K tokens = $${r(v * 1e3)} per 1M tokens` };
  return { perM: v, read: `$${v} per 1M tokens` };
}

const ROUTES: { re: RegExp; href: string; read: string }[] = [
  { re: /admission|fail(ed)? (the )?check|why.*node.*(fail|reject|demot)/i, href: "/app/provider/nodes#admission", read: "Your node's admission results" },
  { re: /receipts?/i, href: "/app/activity", read: "Your requests and their receipts" },
  { re: /usage|spend|spent|bill|activity|history/i, href: "/app/activity", read: "Your requests and spend" },
  { re: /api ?keys?|new key|create (a )?key|keys/i, href: "/app/keys", read: "API keys" },
  { re: /referr|invit/i, href: "/app/provider/referrals", read: "Provider referrals and your invite link" },
  { re: /earn|payout|voucher|settle/i, href: "/app/provider/earnings", read: "Provider earnings and vouchers" },
  { re: /\bnodes?\b|my machines?|run a node|connect.*node|install/i, href: "/app/provider", read: "Connect and run a node" },
  { re: /leaderboard|reputation|best providers?|top providers?|scores?/i, href: "/app/leaderboard", read: "Provider leaderboard by score" },
  { re: /\bproviders?\b/i, href: "/app/leaderboard", read: "Providers and their scores" },
  { re: /status|uptime|incident|outage|down\b/i, href: "/app/status", read: "Network status and incidents" },
  { re: /anchor|settlement|network/i, href: "/app/network", read: "Network stats, anchors and settlements" },
  { re: /claim|royalt|vault|model developer|fund (my|a) model/i, href: "/app/models/fund", read: "Model developer vaults and claims" },
  { re: /what('s| is) new|changelog|release/i, href: "/app/whats-new", read: "What is new" },
  { re: /tiers?|audited|re-?executed|metered|signed mean|what does .* prove/i, href: "/app/models#tiers", read: "What each tier proves and does not prove" },
  { re: /settings|gateway url|data source|sample/i, href: "/app/settings", read: "Settings and data source" },
  { re: /docs|help|how do i|mcp|llms\.txt|sdk|quickstart/i, href: "/app/help", read: "Help, docs and agent setup" },
  { re: /models?|catalog(ue)?/i, href: "/app/models", read: "The model catalogue" },
  { re: /playground|chat|try|prompt/i, href: "/app/playground", read: "The playground" },
];

export function parseIntent(input: string, models: ModelRef[]): Intent {
  const text = input.trim();
  if (!text) return { kind: "none", read: "Type what you want: “route Qwen3 8B under $0.2”, “show my last receipts”." };

  const rid = text.match(/\b(01[0-9A-HJKMNP-TV-Z]{24})\b/);
  if (rid) return { kind: "receipt", id: rid[1]!, href: `/app/receipts/${rid[1]}`, read: `Check receipt ${rid[1]} in the browser` };

  const model = matchModel(text, models);
  const wantsRoute = /\b(route|use|send|cheapest|fastest|lowest latency|quickest|under|below|max|run|call|chat with|ask)\b/i.test(text);
  if (model && (wantsRoute || !ROUTES.some((r) => r.re.test(text.replace(new RegExp(model.name, "i"), ""))))) {
    const sort = /cheap|lowest price|price/i.test(text) ? "price" : /fast|throughput|tok\/s|speed/i.test(text) ? "throughput" : /latency|quick|ttft|first token/i.test(text) ? "latency" : null;
    const price = parsePrice(text);
    const tier = text.match(/\b(re-?executed|audited|metered|signed|upstream-attested)\b/i)?.[1]?.toLowerCase().replace("reexecuted", "re-executed") ?? null;
    const q = new URLSearchParams({ model: model.id });
    if (sort) q.set("sort", sort);
    if (price) q.set("max", String(+price.perM.toFixed(6)));
    if (tier) q.set("tier", tier);
    const parts = [`Route ${model.name}`];
    if (sort) parts.push(`sorted by ${sort}`);
    if (price) parts.push(`at most ${price.read} (prompt and completion)`);
    if (tier) parts.push(`tier ${tier} or stronger`);
    return {
      kind: "route",
      model: model.id,
      sort,
      maxPrice: price ? { prompt: price.perM, completion: price.perM } : null,
      minTier: tier,
      read: wantsRoute ? parts.join(", ") : `Open ${model.name}: endpoints, prices and tiers`,
      href: wantsRoute ? `/app/playground?${q}` : `/app/models/${model.id}`,
    };
  }

  for (const r of ROUTES) if (r.re.test(text)) return { kind: "go", href: r.href, read: r.read };
  return { kind: "none", read: "No match. Try “cheapest Qwen3 8B”, “show my last receipts” or “why did my node fail admission”." };
}

/** The `provider` object a routed request sends (OpenRouter's field names, docs/spec.md section 10). */
export function providerObject(i: Extract<Intent, { kind: "route" }>): Record<string, unknown> | null {
  const p: Record<string, unknown> = {};
  if (i.sort) p.sort = i.sort;
  if (i.maxPrice) p.max_price = i.maxPrice;
  if (i.minTier) p.min_tier = i.minTier;
  return Object.keys(p).length ? p : null;
}
