/**
 * `GET /v1/providers/:provider/live`: what a provider's dashboard polls every few seconds. It reads a handful of rows
 * by index, however busy the provider is, and carries `rev`, which changes when anything on the provider's pages would:
 * a node connecting or leaving, a status or offer from chain, an admission result, a request served, a voucher or a
 * settlement. The page refetches the heavier reads (activity, detail, admission) only when `rev` moves.
 */
import type { Hono } from "hono";
import { sha256Hex } from "@cusp/sdk/receipt-v1";

import { isPubkey } from "./auth/tokens";
import { nodesOf, type EndpointRow } from "./directory/endpoints";
import type { Env } from "./env";
import { badRequest } from "./errors";
import { BoundedCache } from "./http";
import { decodeChannel, PAYMENT_CHANNELS_PROGRAM } from "./payments/channels";
import type { Leg2ChannelInfo, LedgerSnapshot } from "./payments/provider-ledger";
import { JsonRpc } from "./payments/solana";

interface LedgerStub {
  snapshot(provider: string): Promise<LedgerSnapshot>;
  attachChannel(provider: string, info: Leg2ChannelInfo): Promise<unknown>;
}
const ledgerOf = (env: Env, provider: string) => env.PROVIDER_LEDGER.get(env.PROVIDER_LEDGER.idFromName(provider)) as unknown as LedgerStub;

/** From the provider's ledger: earned in all, earned but not in a voucher yet, not settled yet, and this channel's totals. */
export function earningsOf(snap: LedgerSnapshot | null): { earned_micro: string; unvouchered_micro: string; unsettled_micro: string; settled_micro: string; voucher_micro: string | null; channel: string | null } {
  const ch = snap?.channel ?? null;
  return {
    earned_micro: snap?.owedMicro ?? "0",
    unvouchered_micro: snap?.unvoucheredMicro ?? "0",
    unsettled_micro: ch ? (BigInt(ch.signedMicro) - BigInt(ch.settledMicro) + BigInt(snap!.unvoucheredMicro)).toString() : (snap?.unvoucheredMicro ?? "0"),
    settled_micro: ch?.settledMicro ?? "0",
    voucher_micro: snap?.last?.cumulative ?? null,
    channel: ch?.address ?? null,
  };
}

/**
 * After the provider settled on chain: read its payout channel now, so its dashboard shows the settlement at once
 * instead of after the settlement loop's next pass. Closing and closed channels stay the loop's business.
 */
export async function followSettlement(env: Env & { SOLANA_RPC_URL?: string }, provider: string, rpc?: Pick<JsonRpc, "getAccountInfo">): Promise<boolean> {
  if (!env.SOLANA_RPC_URL && !rpc) return false;
  const ledger = ledgerOf(env, provider);
  const ch = (await ledger.snapshot(provider)).channel;
  if (!ch || ch.status !== "open") return false;
  const acct = await (rpc ?? new JsonRpc(env.SOLANA_RPC_URL!, { retries: 1 })).getAccountInfo(ch.address);
  if (!acct || acct.owner !== PAYMENT_CHANNELS_PROGRAM) return false;
  const s = decodeChannel(acct.data);
  if (s.status !== "open" || (s.settled === BigInt(ch.settledMicro) && s.deposit === BigInt(ch.depositMicro))) return false;
  await ledger.attachChannel(provider, { address: ch.address, depositMicro: s.deposit.toString(), settledMicro: s.settled.toString(), status: "open", mint: s.mint });
  return true;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface Totals {
  /** The last 24 hours, one entry per hour that had requests, oldest first. */
  hours: { hour: number; requests: number; ok: number; earned: number; completion_tokens: number }[];
  /** The 6 UTC days before today, oldest first; days without requests are left out. */
  days: { day: string; requests: number; earned: number }[];
}

const recent = new BoundedCache<Totals["hours"]>(500);
const past = new BoundedCache<Totals["days"]>(500);

/**
 * A provider's request totals, for the pages that poll. D1 charges by rows read, so a count over many rows is kept for
 * a while: 10 ms per row, at most a minute (100 requests a day: a second; 6,000 or more: a minute). Finished days are kept
 * for ten minutes. The live route above never waits for this.
 */
export async function totalsOf(db: D1Database, provider: string, now = Date.now()): Promise<Totals> {
  const today = Math.floor(now / DAY) * DAY;
  const dayKey = `${provider}:${today}`;
  let hours = recent.get(provider, now);
  let days = past.get(dayKey, now);
  const [h, d] = await Promise.all([
    hours
      ? null
      : db
          .prepare(
            `SELECT CAST(created_at / ${HOUR} AS INTEGER) * ${HOUR} AS hour, COUNT(*) AS requests, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                    COALESCE(SUM(CAST(provider_micro AS INTEGER)), 0) AS earned, COALESCE(SUM(completion_tokens), 0) AS completion_tokens
               FROM requests WHERE provider = ? AND created_at > ? GROUP BY hour ORDER BY hour`,
          )
          .bind(provider, now - DAY)
          .all<Totals["hours"][number]>(),
    days
      ? null
      : db
          .prepare(
            `SELECT date(created_at / 1000, 'unixepoch') AS day, COUNT(*) AS requests, COALESCE(SUM(CAST(provider_micro AS INTEGER)), 0) AS earned
               FROM requests WHERE provider = ? AND created_at >= ? AND created_at < ? GROUP BY day ORDER BY day`,
          )
          .bind(provider, today - 6 * DAY, today)
          .all<Totals["days"][number]>(),
  ]);
  if (h) {
    hours = h.results;
    recent.set(provider, hours, Math.min(60_000, 10 * hours.reduce((n, x) => n + x.requests, 0)), now);
  }
  if (d) {
    days = d.results;
    past.set(dayKey, days, 10 * 60_000, now);
  }
  return { hours: hours!, days: days! };
}

const failed = new BoundedCache<Record<string, unknown>[]>(500);

/** The last day's failed requests, newest first. Read again only when the count of failures in `hours` changed. */
export async function errorsOf(db: D1Database, provider: string, hours: Totals["hours"], now = Date.now()): Promise<Record<string, unknown>[]> {
  const count = hours.reduce((n, h) => n + h.requests - h.ok, 0);
  if (!count) return [];
  const key = `${provider}:${count}:${hours.filter((h) => h.requests > h.ok).at(-1)!.hour}`;
  const kept = failed.get(key, now);
  if (kept) return kept;
  const { results } = await db.prepare("SELECT id, created_at, signer, model, status, error FROM requests WHERE provider = ? AND created_at > ? AND status != 'ok' ORDER BY created_at DESC LIMIT 50").bind(provider, now - DAY).all<Record<string, unknown>>();
  failed.set(key, results, 60_000, now);
  return results;
}

export function registerLiveRoutes<E extends { Bindings: Env }>(app: Hono<E>): void {
  app.get("/v1/providers/:provider/live", async (c) => {
    const provider = c.req.param("provider");
    if (!isPubkey(provider)) throw badRequest("invalid_provider", "provider must be a wallet address");
    const db = c.env.DB;
    const now = Date.now();
    const [reads, snap] = await Promise.all([
      db.batch<Record<string, unknown>>([
        db.prepare("SELECT signer, model, status, connected, last_seen, engine, gpu_class, inflight, capacity, phase, routable, reason, offer_version FROM endpoints WHERE provider = ? ORDER BY connected DESC, last_seen DESC LIMIT 100").bind(provider),
        db.prepare("SELECT status, stake_micro, signers, offers FROM chain_providers WHERE provider = ?").bind(provider),
        db.prepare("SELECT id, created_at, status, provider_micro FROM requests WHERE provider = ? ORDER BY created_at DESC LIMIT 1").bind(provider),
        db.prepare("SELECT id, at FROM verifier_reports WHERE provider = ? AND kind = 'admission' ORDER BY at DESC LIMIT 1").bind(provider),
      ]),
      ledgerOf(c.env, provider).snapshot(provider).catch(() => null),
    ]);
    // Anyone can dial in and name any provider, so the list is bounded; it is ordered by key again so `rev` holds still.
    const rows = (reads[0]!.results as unknown as EndpointRow[]).sort((a, b) => (`${a.signer}/${a.model}` < `${b.signer}/${b.model}` ? -1 : 1));
    const [chain, last, admission] = [reads[1]!.results[0], reads[2]!.results[0], reads[3]!.results[0]];
    const nodes = nodesOf(rows, now);
    const earnings = earningsOf(snap);
    const rev = sha256Hex(JSON.stringify([nodes.map(({ last_seen: _l, in_flight: _i, ...n }) => n), rows.map((r) => [r.signer, r.model, r.status, r.offer_version]), chain ?? null, last ?? null, admission ?? null, earnings, snap?.withheldMicro, snap?.clawedBackMicro])).slice(0, 16);
    return c.json({
      provider,
      at: now,
      rev,
      registered: !!chain,
      status: nodes[0]?.status ?? (chain ? (chain.status as string) : null),
      chain_status: (chain?.status as string | undefined) ?? null,
      nodes,
      last_request_at: (last?.created_at as number | undefined) ?? null,
      admission_at: (admission?.at as number | undefined) ?? null,
      earnings,
    });
  });
}
