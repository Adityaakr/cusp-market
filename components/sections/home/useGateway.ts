"use client";

/**
 * Live market data for the home page, read from the public gateway in the browser (the site is static). One request
 * set per page load, shared by every section through a module-level promise. Nothing here is invented: when the
 * gateway does not answer, sections show their empty state.
 */
import { useEffect, useState } from "react";
import { apiBase } from "@/lib/site";

export type LiveEndpoint = {
  model: string;
  name: string;
  node: string;
  tier: string;
  /** What the buyer pays per 1M tokens: the provider's price plus 3%. */
  priceIn: number | null;
  priceOut: number | null;
  /** The provider's own price per 1M input and output tokens. */
  providerIn: number | null;
  providerOut: number | null;
  quantization: string;
  engine: string;
  manifestRoot: string;
  provider: string;
  ttftMs: number | null;
  tps: number | null;
  scoreBps: number | null;
  connected: boolean;
  /** Taking buyers' traffic now: registered, admitted and online. */
  routable: boolean;
};

export type LiveModel = { id: string; name: string; licence: string; context: number; endpoints: number };

/**
 * Network totals from GET /v1/network/stats, one definition each (api/src/index.ts): requests served are answered
 * requests, all time; tokens served are their prompt plus completion tokens; online is what routing uses.
 */
export type Network = {
  requestsServed: number;
  tokensServed: number;
  /** Providers registered on chain (not exiting); null when the gateway could not read the registry. */
  onChain: number | null;
  providersOnline: number;
  endpointsOnline: number;
  modelsListed: number;
};

/**
 * Time to first token for the ruler, the stat tile and the chip: the gateway's median over answered requests in the
 * last 24 hours, or all time when that is empty. An older gateway without it: the median of the online endpoints'
 * own medians. Null when there is no measurement.
 */
export type FirstToken = { ms: number; kind: "median"; label: string; short: string };

export type Live = {
  state: "loading" | "ready" | "error";
  status: string;
  /** Null when the gateway's stats could not be read (the tiles say so instead of showing a number). */
  network: Network | null;
  firstToken: FirstToken | null;
  models: LiveModel[];
  endpoints: LiveEndpoint[];
};

const empty: Live = {
  state: "loading",
  status: "",
  network: null,
  firstToken: null,
  models: [],
  endpoints: [],
};

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The gateway's workers.dev hostname keeps answering; it is tried when the public hostname cannot be reached. */
const ALIAS = "https://cusp-api.08quant.workers.dev";
let base = apiBase;

async function json<T>(path: string): Promise<T> {
  const tried = base;
  let res: Response;
  try {
    res = await fetch(`${tried}${path}`, { cache: "no-store" });
  } catch (err) {
    if (tried === ALIAS || apiBase !== "https://api.cusp.fi") throw err;
    base = ALIAS;
    res = await fetch(`${ALIAS}${path}`, { cache: "no-store" });
  }
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

type RawModel = { id: string; name?: string; context_length?: number; cusp?: { licence?: string; endpoints?: number; auto?: boolean; community?: boolean } };
type RawEndpoint = {
  model: string;
  name?: string;
  node?: string;
  tier?: string;
  pricing?: { prompt?: string; completion?: string; provider_prompt?: string; provider_completion?: string } | null;
  provider?: string;
  quantization?: string;
  engine?: string;
  manifest_root?: string;
  ttft_p50_ms?: number;
  tps_p50?: number;
  score_bps?: number;
  connected?: boolean;
  routable?: boolean;
};

type RawStats = {
  all_time?: { requests?: number | null; ok?: number | null; tokens_served?: number | null };
  live?: { providers?: number | null; endpoints?: number | null };
  providers?: { registered_on_chain?: number | null };
  models_listed?: number;
  ttft?: { p50_ms?: number | null; n?: number; window?: "24h" | "all" };
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

async function load(): Promise<Live> {
  const [status, models, stats] = await Promise.all([
    json<{ status: string }>("/v1/status"),
    json<{ data: RawModel[] }>("/v1/models"),
    json<RawStats>("/v1/network/stats").catch(() => null),
  ]);
  const rows: LiveModel[] = models.data.filter((m) => !m.cusp?.auto && !m.cusp?.community).map((m) => ({
    id: m.id,
    name: m.name ?? m.id,
    licence: m.cusp?.licence ?? "",
    context: m.context_length ?? 0,
    endpoints: m.cusp?.endpoints ?? 0,
  }));
  const lists = await Promise.all(
    rows
      .filter((m) => m.endpoints > 0)
      .map((m) => json<{ data: RawEndpoint[] }>(`/v1/models/${m.id}/endpoints`).catch(() => ({ data: [] as RawEndpoint[] }))),
  );
  const endpoints = lists.flatMap((l) =>
    l.data.map((e) => ({
      model: e.model,
      name: e.name ?? "node",
      node: e.node ?? "",
      tier: e.tier ?? "signed",
      priceIn: num(e.pricing?.prompt),
      priceOut: num(e.pricing?.completion),
      providerIn: num(e.pricing?.provider_prompt),
      providerOut: num(e.pricing?.provider_completion),
      quantization: e.quantization ?? "",
      engine: e.engine ?? "",
      manifestRoot: e.manifest_root ?? "",
      provider: e.provider ?? "",
      ttftMs: e.ttft_p50_ms ? Math.round(e.ttft_p50_ms) : null,
      tps: num(e.tps_p50),
      scoreBps: num(e.score_bps),
      connected: Boolean(e.connected),
      routable: Boolean(e.routable),
    })),
  );
  const a = stats?.all_time;
  const network: Network | null =
    a && stats?.live
      ? {
          requestsServed: num(a.ok) ?? 0,
          tokensServed: num(a.tokens_served) ?? 0,
          onChain: num(stats.providers?.registered_on_chain),
          providersOnline: num(stats.live.providers) ?? 0,
          endpointsOnline: num(stats.live.endpoints) ?? 0,
          modelsListed: num(stats.models_listed) ?? rows.length,
        }
      : null;

  // One median for the ruler, the tile and the chip, straight from the gateway's requests.
  let firstToken: FirstToken | null = null;
  const p50 = num(stats?.ttft?.p50_ms);
  if (p50 !== null) {
    const all = stats?.ttft?.window === "all";
    firstToken = { ms: Math.round(p50), kind: "median", label: all ? "all time" : "last 24 hours", short: all ? "all time" : "24h" };
  } else if (!stats?.ttft) {
    const perNode = new Map<string, number>();
    for (const e of endpoints) if (e.connected && e.ttftMs !== null) perNode.set(e.node || e.provider, e.ttftMs);
    const m = median([...perNode.values()]);
    if (m !== null) firstToken = { ms: Math.round(m), kind: "median", label: "recent requests", short: "recent" };
  }

  return { state: "ready", status: status.status, network, firstToken, models: rows, endpoints };
}

let pending: Promise<Live> | null = null;
const readers = new Set<(v: Live) => void>();

const read = () => (pending ??= load().catch(() => ({ ...empty, state: "error" as const })));

/** Read the gateway again, for every section on the page: the "Try again" of an error state. */
export function retryGateway() {
  pending = null;
  readers.forEach((set) => set(empty));
  void read().then((v) => readers.forEach((set) => set(v)));
}

export function useGateway(): Live {
  const [live, setLive] = useState<Live>(empty);
  useEffect(() => {
    let alive = true;
    readers.add(setLive);
    void read().then((v) => alive && setLive(v));
    return () => {
      alive = false;
      readers.delete(setLive);
    };
  }, []);
  return live;
}

/** Large counts read short: 9,840 stays whole, 12,400 reads 12.4K and 3,200,000 reads 3.2M. */
export const compact = (n: number) => (n < 10_000 ? n.toLocaleString("en-US") : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n));

export const fmtPrice = (v: number | null) => (v === null ? "--" : v < 1 ? v.toFixed(3) : v.toFixed(2));
