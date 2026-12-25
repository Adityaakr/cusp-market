/** Directory reads from D1 (docs/spec.md section 11). Rows are written by ProviderConnection objects and the verifier. */
import { RefreshingCache, type Later } from "../cache";
import { nearest } from "../db";
import type { Endpoint, Tier } from "../routing/route";

export interface EndpointRow {
  signer: string;
  model: string;
  provider: string;
  name: string;
  operator: string;
  manifest_root: string;
  quantization: string;
  context_length: number;
  max_output: number;
  supports: string;
  price_in: string | null;
  price_out: string | null;
  price_cached: string | null;
  offer_version: number | null;
  status: string;
  routable: number;
  reason: string | null;
  tier: string;
  score_bps: number;
  capacity: number;
  inflight: number;
  ttft_p50_ms: number | null;
  tps_p50: number | null;
  connected: number;
  last_seen: number;
  engine: string | null;
  gpu_class: string | null;
  faults: number;
  /** `loading` and `draining` endpoints are never routable. */
  phase: string;
  phase_since: number | null;
  cold_start_ms: number | null;
  /** 1 for a community model this provider publishes (migration 0019, catalog/community.ts). */
  community: number;
  /** Router inputs measured by the gateway (migration 0004). */
  prefill_tps?: number | null;
  queued?: number | null;
  kv_usage?: number | null;
  decode_gap_ms?: number | null;
  gap_p95_ms?: number | null;
}

export function toEndpoint(r: EndpointRow): Endpoint {
  let supports = { tools: false, json: false, reasoning: false };
  try {
    supports = { ...supports, ...(JSON.parse(r.supports) as typeof supports) };
  } catch {
    /* keep defaults */
  }
  return {
    provider: r.provider,
    signer: r.signer,
    name: r.name,
    operator: r.operator === "cusp" ? "cusp" : "independent",
    model: r.model,
    manifestRoot: r.manifest_root,
    quantization: r.quantization,
    contextLength: r.context_length,
    maxOutput: r.max_output,
    supports,
    price: { priceIn: BigInt(r.price_in ?? "0"), priceOut: BigInt(r.price_out ?? "0"), priceCached: BigInt(r.price_cached ?? r.price_in ?? "0") },
    offerVersion: r.offer_version ?? 0,
    status: r.status as Endpoint["status"],
    tier: (r.tier || "signed") as Tier,
    scoreBps: r.score_bps,
    capacity: r.capacity,
    inflight: r.inflight,
    ttftP50Ms: r.ttft_p50_ms,
    tpsP50: r.tps_p50,
    prefillTps: r.prefill_tps ?? null,
    queued: r.queued ?? 0,
    kvUsage: r.kv_usage ?? null,
    decodeGapMs: r.decode_gap_ms ?? null,
    nodeState: r.phase === "loading" || r.phase === "draining" ? r.phase : "ready",
  };
}

/**
 * A node that has not been seen for this long is treated as offline even if its row says connected. Connected nodes
 * refresh last_seen every 5 minutes (ProviderConnection.heartbeat); a close frame marks them offline at once.
 */
export const STALE_MS = 12 * 60_000;

const cache = new RefreshingCache<EndpointRow[]>({ ttlMs: 3_000, refreshMs: 1_500 });

/** Every model's endpoints that can take a request now: a request may fall back to another model (routing/models.ts). */
export function liveEndpoints(db: D1Database, later?: Later): Promise<EndpointRow[]> {
  return cache.get("live", async () => (await nearest(db).prepare("SELECT * FROM endpoints WHERE connected = 1 AND routable = 1 AND phase = 'ready' AND last_seen > ?").bind(Date.now() - STALE_MS).all<EndpointRow>()).results, later);
}

export async function allEndpoints(db: D1Database, opts: { model?: string; provider?: string; includeOffline?: boolean } = {}): Promise<EndpointRow[]> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.model) {
    where.push("model = ?");
    args.push(opts.model);
  }
  if (opts.provider) {
    where.push("provider = ?");
    args.push(opts.provider);
  }
  if (!opts.includeOffline) where.push("connected = 1");
  const sql = `SELECT * FROM endpoints${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY model, price_out`;
  const { results } = await db.prepare(sql).bind(...args).all<EndpointRow>();
  return results;
}

/**
 * A provider's rows without nodes that only claim to belong to it. An unregistered node can name any provider in its
 * hello, so once a provider has a registered node, unregistered rows under its address are dropped.
 */
export function withoutImpostors<T extends { status: unknown }>(rows: T[]): T[] {
  const registered = rows.filter((r) => r.status !== "unregistered");
  return registered.length ? registered : rows;
}

export interface NodeView {
  node: string;
  version: null;
  status: string;
  connected: boolean;
  last_seen: number;
  engine: string | null;
  gpu_class: string | null;
  models: string[];
  /** Per model: whether requests are routed to it, and why not. */
  routes: { model: string; routable: boolean; reason: string | null }[];
  in_flight: number;
  capacity: number;
  /** `serving`, `loading`, `draining` or `offline`. */
  phase: string;
}

type NodeRow = Pick<EndpointRow, "signer" | "model" | "status" | "connected" | "last_seen" | "engine" | "gpu_class" | "inflight" | "capacity" | "phase" | "routable" | "reason">;

/** A provider's rows as nodes. A connected node's rows for models it no longer announces are left out. */
export function nodesOf(rows: NodeRow[], now = Date.now()): NodeView[] {
  const by = new Map<string, NodeRow[]>();
  for (const r of withoutImpostors(rows)) by.set(r.signer, [...(by.get(r.signer) ?? []), r]);
  return [...by.entries()].map(([node, all]) => {
    // A node that leaves is marked at once, or within 2 heartbeats when it just goes silent (ProviderConnection.alarm).
    const live = all.filter((r) => r.connected === 1 && now - r.last_seen < STALE_MS);
    const mine = live.length ? live : all;
    const phase = mine.find((r) => r.phase !== "ready")?.phase ?? "ready";
    return {
      node,
      version: null,
      status: mine[0]!.status,
      connected: live.length > 0,
      last_seen: Math.max(...all.map((r) => r.last_seen)),
      engine: mine[0]!.engine ?? null,
      gpu_class: mine[0]!.gpu_class ?? null,
      models: mine.map((r) => r.model),
      routes: mine.map((r) => ({ model: r.model, routable: live.length > 0 && r.routable === 1, reason: r.reason })),
      in_flight: live.length ? Math.max(0, ...mine.map((r) => r.inflight ?? 0)) : 0,
      capacity: Math.max(0, ...mine.map((r) => r.capacity ?? 0)),
      phase: !live.length ? "offline" : phase === "ready" ? "serving" : phase,
    };
  });
}
