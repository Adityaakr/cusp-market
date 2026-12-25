/**
 * The network ledger (GET /v1/network/ledger, ApiNetworkLedger in lib/cusp/api-types.ts): hourly receipt anchors,
 * on-chain settlements, open channels and money totals, for the app's Network page.
 *
 * Settlements are what PaymentsOps sent: each pass records its transactions (recordSettlements). Totals are
 * from the requests table: what buyers paid above the providers' share is split between CUSP's fee and the model
 * developers' vaults by the configured basis points; `settled_micro` is what leg-1 claims moved on chain.
 */
import type { Hono } from "hono";

import { STALE_MS } from "./directory/endpoints";
import { fees as feesOf, type Env } from "./env";
import type { OpsReport } from "./payments/ops-core";

interface Row {
  signature: string;
  kind: string;
  leg: 1 | 2;
  at: number;
  channels: number;
  channel: string | null;
  amount_micro: string;
}

const num = (v: unknown): string => (typeof v === "string" && /^\d+$/.test(v) ? v : typeof v === "number" && Number.isFinite(v) && v >= 0 ? String(Math.floor(v)) : "0");

/** The transactions one PaymentsOps pass sent, as ledger rows (events without a signature sent nothing). */
export function settlementRows(report: OpsReport): Row[] {
  const rows: Row[] = [];
  for (const e of report.leg1) {
    if (!e.signature) continue;
    if (e.kind === "settled") rows.push({ signature: e.signature, kind: e.kind, leg: 1, at: e.at, channels: e.channels.length, channel: e.channels.length === 1 ? e.channels[0]! : null, amount_micro: num(e.detail.total) });
    else if (e.kind === "sealed_with_voucher" || e.kind === "sealed_without_voucher") rows.push({ signature: e.signature, kind: e.kind, leg: 1, at: e.at, channels: e.channels.length, channel: e.channels[0] ?? null, amount_micro: num(e.detail.settled) });
  }
  for (const e of report.leg2) {
    if (!e.signature) continue;
    const amount = e.kind === "opened" ? e.detail.deposit : e.kind === "topped_up" ? e.detail.added : e.kind === "distributed" ? e.detail.settled : null;
    if (amount === null || amount === undefined) continue;
    rows.push({ signature: e.signature, kind: e.kind, leg: 2, at: report.at, channels: 1, channel: e.channel, amount_micro: num(amount) });
  }
  return rows;
}

export async function recordSettlements(db: D1Database | undefined, report: OpsReport): Promise<void> {
  const rows = settlementRows(report);
  if (!db || !rows.length) return;
  await db.batch(rows.map((r) => db.prepare("INSERT OR IGNORE INTO settlements (signature, kind, leg, at, channels, channel, amount_micro) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(r.signature, r.kind, r.leg, r.at, r.channels, r.channel, r.amount_micro)));
}

/** Split what buyers paid above the providers' share into CUSP's fee and the developers' share. */
export function splitMargin(marginMicro: bigint, fees: { feeBps: number; devShareBps: number; royaltyBps: number }): { fees: bigint; dev: bigint } {
  const total = BigInt(fees.feeBps + fees.devShareBps + fees.royaltyBps);
  if (total === 0n || marginMicro <= 0n) return { fees: 0n, dev: 0n };
  const f = (marginMicro * BigInt(fees.feeBps)) / total;
  return { fees: f, dev: marginMicro - f };
}

/** With this many timed requests in the last 24 hours, the speed figures are the day's; with fewer, the last 7 days'. */
export const DAY_SAMPLE = 200;
/** The fewest requests a median is taken over: with fewer in 7 days, the window is all time. */
export const MIN_SAMPLE = 5;

export type SpeedWindow = "24h" | "7d" | "all";
export interface Speed {
  /** Every timed request, whichever provider answered it. */
  network: { p50_ms: number | null; n: number; window: SpeedWindow };
  /** The provider and model with the lowest median among those serving now; null when none has MIN_SAMPLE requests. */
  fastest_route: { model: string; provider: string; name: string; p50_ms: number; n: number; window: SpeedWindow } | null;
  /**
   * Through the gateway: from a request reaching it to the first token it relayed, so its own time and the trip to the
   * provider are in it, and any node that was tried first. By the gateway's clock; the buyer's own network is not in it.
   */
  end_to_end: { p50_ms: number | null; n: number; window: SpeedWindow };
}

/** The provider's signed time to first token, or the gateway's own (requests.gw_ttft_ms). */
type TimedBy = "ttft_ms" | "gw_ttft_ms";

/** An answered request with a time to first token, from somebody using CUSP (src/traffic.ts); `all` adds CUSP's own checks. Never a keep-warm request. */
const timed = (all: boolean, by: TimedBy = "ttft_ms") => `status = 'ok' AND ${by} IS NOT NULL AND ${all ? "traffic IS NOT 'warm'" : "traffic IS NULL"}`;

/**
 * The median time to first token of answered requests since `since` (all time when null), straight from D1. The middle
 * one or two rows are read by offset, so no row list leaves the database.
 */
export async function ttftMedian(db: D1Database, since: number | null, opts: { all?: boolean; by?: TimedBy } = {}): Promise<{ p50_ms: number | null; n: number }> {
  const by = opts.by ?? "ttft_ms";
  const where = `${timed(!!opts.all, by)}${since === null ? "" : " AND created_at > ?"}`;
  const bind = since === null ? [] : [since];
  const n = (await db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE ${where}`).bind(...bind).first<{ n: number }>())?.n ?? 0;
  if (!n) return { p50_ms: null, n: 0 };
  const mid = await db.prepare(`SELECT ${by} AS ms FROM requests WHERE ${where} ORDER BY ${by} LIMIT ? OFFSET ?`).bind(...bind, n % 2 ? 1 : 2, Math.floor((n - 1) / 2)).all<{ ms: number }>();
  const xs = mid.results.map((r) => r.ms);
  return { p50_ms: xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null, n };
}

/** The same median for each provider and model that is serving now, fastest first. */
async function routeMedians(db: D1Database, since: number | null, all: boolean, now: number): Promise<{ model: string; provider: string; name: string; p50_ms: number; n: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT t.provider, t.model, t.n, AVG(t.ttft_ms) AS p50, (SELECT e.name FROM endpoints e WHERE e.provider = t.provider AND e.model = t.model AND e.connected = 1 AND e.routable = 1 LIMIT 1) AS name
         FROM (SELECT provider, model, ttft_ms, ROW_NUMBER() OVER (PARTITION BY provider, model ORDER BY ttft_ms) AS i, COUNT(*) OVER (PARTITION BY provider, model) AS n
                 FROM requests WHERE ${timed(all)} AND created_at > ?) t
        WHERE t.i IN ((t.n + 1) / 2, (t.n + 2) / 2)
          AND EXISTS (SELECT 1 FROM endpoints e WHERE e.provider = t.provider AND e.model = t.model AND e.connected = 1 AND e.routable = 1 AND e.last_seen > ?)
        GROUP BY t.provider, t.model ORDER BY p50, t.n DESC`,
    )
    .bind(since ?? 0, now - STALE_MS)
    .all<{ provider: string; model: string; name: string | null; n: number; p50: number }>();
  return results.map((r) => ({ model: r.model, provider: r.provider, name: r.name ?? r.provider, p50_ms: Math.round(r.p50), n: r.n }));
}

/**
 * The public speed figures. A window needs enough requests for its median to hold still: the last 24 hours once they
 * have DAY_SAMPLE, else the last 7 days, else all time. The figure carries its window and its count, so a page can say
 * exactly what it shows.
 */
export async function speedOf(db: D1Database, opts: { all?: boolean; now?: number } = {}): Promise<Speed> {
  const now = opts.now ?? Date.now();
  const all = !!opts.all;
  const day = now - 86_400_000;
  const week = now - 7 * 86_400_000;
  const over = async (by: TimedBy) => {
    const today = await ttftMedian(db, day, { all, by });
    if (today.n >= DAY_SAMPLE) return { ...today, window: "24h" as const };
    const w = await ttftMedian(db, week, { all, by });
    return w.n >= MIN_SAMPLE ? { ...w, window: "7d" as const } : { ...(await ttftMedian(db, null, { all, by })), window: "all" as const };
  };
  const [network, end_to_end] = await Promise.all([over("ttft_ms"), over("gw_ttft_ms")]);
  const fastest = async (since: number | null, window: SpeedWindow) => {
    const r = (await routeMedians(db, since, all, now)).find((x) => x.n >= MIN_SAMPLE);
    return r ? { ...r, window } : null;
  };
  // Routes start from the network's window, and widen when no route has enough requests in it.
  const route = (network.window === "24h" ? await fastest(day, "24h") : null) ?? (network.window !== "all" ? await fastest(week, "7d") : null) ?? (await fastest(null, "all"));
  return { network, fastest_route: route, end_to_end };
}

/** What one logged request adds to the all-time counters (migration 0016). */
export interface Counted {
  id: string;
  ok: boolean;
  promptTokens: number | null;
  completionTokens: number | null;
  billedMicro: bigint;
  at: number;
}

/**
 * Add one request to the all-time counters. Put it in the same batch as the request's row and before it: a request id
 * already logged (a replaced row) adds nothing, so a retry never counts twice.
 */
export function countRequest(db: D1Database, r: Counted): D1PreparedStatement {
  const prompt = r.promptTokens ?? 0;
  const completion = r.completionTokens ?? 0;
  return db
    .prepare(
      `INSERT INTO network_totals (id, requests, ok, prompt_tokens, completion_tokens, tokens_served, billed_micro, first_at)
       SELECT 1, 1, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM requests WHERE id = ?)
       ON CONFLICT(id) DO UPDATE SET requests = requests + 1, ok = ok + excluded.ok, prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         completion_tokens = completion_tokens + excluded.completion_tokens, tokens_served = tokens_served + excluded.tokens_served,
         billed_micro = billed_micro + excluded.billed_micro, first_at = MIN(COALESCE(first_at, excluded.first_at), excluded.first_at)`,
    )
    .bind(r.ok ? 1 : 0, prompt, completion, r.ok ? prompt + completion : 0, Number(r.billedMicro), r.at, r.id);
}

/** The all-time counters, or null before migration 0016 has run. */
export async function readTotals(db: D1Database): Promise<{ requests: number; ok: number; prompt_tokens: number; completion_tokens: number; tokens_served: number; billed_micro: number; since: number | null } | null> {
  const row = await db
    .prepare("SELECT requests, ok, prompt_tokens, completion_tokens, tokens_served, billed_micro, first_at FROM network_totals WHERE id = 1")
    .first<{ requests: number; ok: number; prompt_tokens: number; completion_tokens: number; tokens_served: number; billed_micro: number; first_at: number | null }>()
    .catch(() => null);
  if (!row) return null;
  const { first_at, ...rest } = row;
  return { ...rest, since: first_at };
}

type OpsStatus = { last: { channels: number } | null };

export function registerNetworkRoutes<E extends { Bindings: Env }>(app: Hono<E>): void {
  app.get("/v1/network/ledger", async (c) => {
    const db = c.env.DB;
    const [anchors, settlements, money, leg2] = await Promise.all([
      db.prepare("SELECT kind, epoch, root, count, posted_at, signature FROM anchors WHERE signature IS NOT NULL AND count > 0 ORDER BY posted_at DESC LIMIT 48").all<{ kind: string; epoch: number; root: string; count: number; posted_at: number; signature: string }>(),
      db.prepare("SELECT signature, at, leg, channels, amount_micro FROM settlements ORDER BY at DESC LIMIT 50").all<{ signature: string; at: number; leg: number; channels: number; amount_micro: string }>(),
      db.prepare("SELECT COALESCE(SUM(CAST(billed_micro AS INTEGER)), 0) AS billed, COALESCE(SUM(CAST(provider_micro AS INTEGER)), 0) AS provider, (SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) FROM settlements WHERE leg = 1) AS settled FROM requests WHERE status = 'ok'").first<{ billed: number; provider: number; settled: number }>(),
      // A provider channel is open from its "opened" until it is distributed.
      db.prepare("SELECT COUNT(DISTINCT channel) AS n FROM settlements WHERE leg = 2 AND kind = 'opened' AND channel NOT IN (SELECT channel FROM settlements WHERE leg = 2 AND kind = 'distributed' AND channel IS NOT NULL)").first<{ n: number }>(),
    ]);
    const ops = (c.env as unknown as { PAYMENTS_OPS?: DurableObjectNamespace }).PAYMENTS_OPS;
    const status = ops ? await (ops.get(ops.idFromName("ops")) as unknown as { status(): Promise<OpsStatus> }).status().catch(() => null) : null;
    const margin = BigInt(Math.floor(money?.billed ?? 0)) - BigInt(Math.floor(money?.provider ?? 0));
    const split = splitMargin(margin, feesOf(c.env));
    return c.json(
      {
        anchors: anchors.results.map((a) => ({ kind: a.kind, epoch: a.epoch, root: a.root, count: a.count, posted_at: a.posted_at, signature: a.signature })),
        settlements: settlements.results.map((s) => ({ signature: s.signature, at: s.at, leg: s.leg === 2 ? 2 : 1, channels: s.channels, amount_micro: s.amount_micro })),
        open_channels: { leg1: status?.last?.channels ?? 0, leg2: leg2?.n ?? 0 },
        totals: { settled_micro: String(Math.floor(money?.settled ?? 0)), dev_vaults_micro: split.dev.toString(), fees_micro: split.fees.toString() },
      },
      200,
      { "cache-control": "public, max-age=30" },
    );
  });
}
