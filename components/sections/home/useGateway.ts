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

export type Live = {
  state: "loading" | "ready" | "error";
  status: string;
  lastHour: { n: number; ok: number; ttftMs: number | null };
  models: LiveModel[];
  endpoints: LiveEndpoint[];
};

const empty: Live = { state: "loading", status: "", lastHour: { n: 0, ok: 0, ttftMs: null }, models: [], endpoints: [] };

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

async function load(): Promise<Live> {
  const [status, models] = await Promise.all([
    json<{ status: string; last_hour?: { n: number; ok: number; ttft_ms?: number } }>("/v1/status"),
    json<{ data: RawModel[] }>("/v1/models"),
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
  return {
    state: "ready",
    status: status.status,
    lastHour: { n: status.last_hour?.n ?? 0, ok: status.last_hour?.ok ?? 0, ttftMs: t ? Math.round(t) : null },
    models: rows,
    endpoints,
  };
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
