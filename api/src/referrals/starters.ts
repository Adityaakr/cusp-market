/**
 * Starter-request priority: invited providers on probation that still need requests for their referral to count. The
 * cron marks them (rules.ts refreshReferrals); the router gives them a small lead in its draw (route.ts STARTER_WEIGHT),
 * and nothing else changes: what the verifier holds back stays held back, and the probation cap applies.
 */
import { RefreshingCache, type Later } from "../cache";
import { nearest, type Reads } from "../db";
import type { Endpoint } from "../routing/route";

const cache = new RefreshingCache<Set<string>>({ ttlMs: 60_000, refreshMs: 30_000 });

export const loadStarters = (db: D1Database, later?: Later): Promise<Set<string>> => cache.get("starters", () => readStarters(nearest(db)), later);

export async function readStarters(db: Reads): Promise<Set<string>> {
  // A gateway deployed before its migration keeps routing, without the lead.
  const rows = await db.prepare("SELECT invitee FROM referrals WHERE starter = 1 AND excluded IS NULL").all<{ invitee: string }>().then((r) => r.results, () => []);
  return new Set(rows.map((r) => r.invitee));
}

export const withStarters = (eps: Endpoint[], starters: Set<string>): Endpoint[] => (starters.size ? eps.map((e) => (starters.has(e.provider) && (e.status === "probation" || e.status === "registered") ? { ...e, starter: true } : e)) : eps);
