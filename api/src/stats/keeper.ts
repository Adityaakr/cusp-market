/**
 * Keeps the answer of GET /v1/stats: one Durable Object reads the chain and adds up the figures, so neither the cron nor
 * a visitor's request pays for it. The cron wakes it every 5 minutes; a read of an answer older than REFRESH_MS does too.
 */
import { DurableObject } from "cloudflare:workers";
import type { Hono } from "hono";

import { ApiError } from "../errors";
import type { Env } from "../env";
import { STALE_MS } from "../directory/endpoints";
import { JsonRpc } from "../payments/solana";
import { refreshStats } from "./refresh";

export type StatsKeeperEnv = Env & { STATS?: DurableObjectNamespace<StatsKeeper>; SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string };

/** A read of an answer older than this asks for a new one. */
export const REFRESH_MS = 120_000;

export class StatsKeeper extends DurableObject<StatsKeeperEnv> {
  private running: Promise<void> | null = null;
  private last = 0;

  /** One pass at a time; callers that arrive meanwhile share it, and one straight after it has nothing to do. */
  async refresh(): Promise<void> {
    if (!this.running && Date.now() - this.last < REFRESH_MS / 2) return;
    const env = this.env;
    this.running ??= refreshStats(env, env.SOLANA_RPC_URL ? new JsonRpc(env.SOLANA_RPC_URL) : null, Date.now())
      .then(() => void (this.last = Date.now()))
      .finally(() => (this.running = null));
    return this.running;
  }
}

const keeper = (env: StatsKeeperEnv) => env.STATS?.get(env.STATS.idFromName("stats"));

/** The cron's part: who is online now, then a new answer. */
export async function statsCron(env: StatsKeeperEnv, now = Date.now()): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO provider_uptime (day, provider, checks, online)
       SELECT ?1, p.provider, 1, EXISTS (SELECT 1 FROM endpoints e WHERE e.provider = p.provider AND e.connected = 1 AND e.last_seen > ?2)
       FROM (SELECT provider FROM chain_providers WHERE status != 'exiting' UNION SELECT provider FROM endpoints) p WHERE true
     ON CONFLICT (day, provider) DO UPDATE SET checks = checks + 1, online = online + excluded.online`,
  )
    .bind(new Date(now).toISOString().slice(0, 10), now - STALE_MS)
    .run();
  await keeper(env)?.refresh();
}

export function registerStatsRoutes<E extends { Bindings: Env }>(app: Hono<E>): void {
  app.get("/v1/stats", async (c) => {
    const env = c.env as StatsKeeperEnv;
    const row = await env.DB.prepare("SELECT value, at FROM stats_state WHERE key = 'body'").first<{ value: string; at: number }>();
    if (!row || Date.now() - row.at > REFRESH_MS) {
      const again = keeper(env)?.refresh().catch((e: unknown) => console.log(`stats: ${String(e)}`));
      if (again) c.executionCtx.waitUntil(again);
    }
    if (!row) throw new ApiError(503, "server_error", "stats_not_ready", "The figures are being added up for the first time. Try again in a minute.");
    return c.body(row.value, 200, { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30" });
  });
}
