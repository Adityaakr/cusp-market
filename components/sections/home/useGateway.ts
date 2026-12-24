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
  /** The provider's own price per 1M output tokens. */
  providerOut: number | null;
  quantization: string;
  engine: string;
  manifestRoot: string;
  provider: string;
  ttftMs: number | null;
  tps: number | null;
  scoreBps: number | null;
  connected: boolean;
};

export type LiveModel = { id: string; name: string; licence: string; context: number; endpoints: number };

/** The traffic window shown: the last hour, widened to 24 hours and then 7 days while the shorter one had no requests. */
export type Traffic = { window: "1h" | "24h" | "7d"; label: string; n: number; ok: number };

/**
 * Time to first token for the ruler and the stat tiles: a median (the window's own when the gateway reports one,
 * otherwise the median of the online endpoints' medians over their recent requests); the window's average only when
 * no median exists. Null when there is no measurement at all.
 */
export type FirstToken = { ms: number; kind: "average" | "median"; label: string; short: string };

export type Live = {
  state: "loading" | "ready" | "error";
  status: string;
  lastHour: { n: number; ok: number; ttftMs: number | null };
  /** Null when no window up to 7 days had a request. */
  traffic: Traffic | null;
  firstToken: FirstToken | null;
  models: LiveModel[];
  endpoints: LiveEndpoint[];
};

const empty: Live = {
  state: "loading",
  status: "",
  lastHour: { n: 0, ok: 0, ttftMs: null },
  traffic: null,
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

type RawModel = { id: string; name?: string; context_length?: number; cusp?: { licence?: string; endpoints?: number; auto?: boolean } };
type RawEndpoint = {
  model: string;
  name?: string;
  node?: string;
  tier?: string;
  pricing?: { prompt?: string; completion?: string; provider_completion?: string };
  provider?: string;
  quantization?: string;
  engine?: string;
  manifest_root?: string;
  ttft_p50_ms?: number;
  tps_p50?: number;
  score_bps?: number;
  connected?: boolean;
};

/** A window in /v1/network/stats. `ttft_ms` / `ttft_p50_ms` are read when the gateway reports them. */
type RawWindow = { requests?: number; ok?: number | null; ttft_ms?: number | null; ttft_p50_ms?: number | null };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

async function load(): Promise<Live> {
  const [status, models, stats] = await Promise.all([
    json<{ status: string; last_hour?: { n: number; ok: number | null; ttft_ms?: number | null } }>("/v1/status"),
    json<{ data: RawModel[] }>("/v1/models"),
    json<{ last_24h?: RawWindow; last_7d?: RawWindow }>("/v1/network/stats").catch(() => null),
  ]);
  const rows: LiveModel[] = models.data.filter((m) => !m.cusp?.auto).map((m) => ({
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
      providerOut: num(e.pricing?.provider_completion),
      quantization: e.quantization ?? "",
      engine: e.engine ?? "",
      manifestRoot: e.manifest_root ?? "",
      provider: e.provider ?? "",
      ttftMs: e.ttft_p50_ms ? Math.round(e.ttft_p50_ms) : null,
      tps: num(e.tps_p50),
      scoreBps: num(e.score_bps),
      connected: Boolean(e.connected),
    })),
  );
  const t = status.last_hour?.ttft_ms;
  const lastHour = { n: status.last_hour?.n ?? 0, ok: status.last_hour?.ok ?? 0, ttftMs: t ? Math.round(t) : null };

  // Widen the window while the shorter one had no traffic. No numbers are made up: a window is shown only as reported.
  const windows: { w: Traffic["window"]; label: string; raw: RawWindow | undefined }[] = [
    { w: "1h", label: "last hour", raw: { requests: lastHour.n, ok: lastHour.ok, ttft_ms: lastHour.ttftMs } },
    { w: "24h", label: "last 24 hours", raw: stats?.last_24h },
    { w: "7d", label: "last 7 days", raw: stats?.last_7d },
  ];
  const hit = windows.find((x) => (x.raw?.requests ?? 0) > 0);
  const traffic: Traffic | null = hit ? { window: hit.w, label: hit.label, n: hit.raw!.requests ?? 0, ok: hit.raw!.ok ?? 0 } : null;

  // The ruler and tiles show a median: each online node's median over its recent requests, then the median across
  // nodes (one value per node; a node serving two models reports the same median for both). An average is used only
  // when no node has a median yet, and is labelled as one: a few slow requests skew it.
  let firstToken: FirstToken | null = null;
  const perNode = new Map<string, number>();
  for (const e of endpoints) if (e.connected && e.ttftMs !== null) perNode.set(e.node || e.provider, e.ttftMs);
  const m = median([...perNode.values()]);
  const p50 = hit?.raw?.ttft_p50_ms;
  const avg = hit?.raw?.ttft_ms;
  if (hit && p50) firstToken = { ms: Math.round(p50), kind: "median", label: hit.label, short: hit.w };
  else if (m !== null) firstToken = { ms: Math.round(m), kind: "median", label: "recent requests", short: "recent" };
  else if (hit && avg) firstToken = { ms: Math.round(avg), kind: "average", label: hit.label, short: hit.w };

  return { state: "ready", status: status.status, lastHour, traffic, firstToken, models: rows, endpoints };
}

let pending: Promise<Live> | null = null;

export function useGateway(): Live {
  const [live, setLive] = useState<Live>(empty);
  useEffect(() => {
    let alive = true;
    pending ??= load().catch(() => ({ ...empty, state: "error" as const }));
    pending.then((v) => alive && setLive(v));
    return () => {
      alive = false;
    };
  }, []);
  return live;
}

export const fmtPrice = (v: number | null) => (v === null ? "--" : v < 1 ? v.toFixed(3) : v.toFixed(2));
