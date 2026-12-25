/**
 * Starter-request priority: invited providers on probation that still need requests for their referral to count. The
 * cron marks them (rules.ts refreshReferrals); the router gives them a small lead in its draw (route.ts STARTER_WEIGHT),
 * and nothing else changes: what the verifier holds back stays held back, and the probation cap applies.
 */
import type { Endpoint } from "../routing/route";

const CACHE_MS = 60_000;
let cache: { at: number; value: Set<string> } | null = null;

export async function loadStarters(db: D1Database, now = Date.now(), fresh = false): Promise<Set<string>> {
  if (!fresh && cache && now - cache.at < CACHE_MS) return cache.value;
  // A gateway deployed before its migration keeps routing, without the lead.
  const rows = await db.prepare("SELECT invitee FROM referrals WHERE starter = 1 AND excluded IS NULL").all<{ invitee: string }>().then((r) => r.results, () => []);
  const value = new Set(rows.map((r) => r.invitee));
  cache = { at: now, value };
  return value;
}

export const withStarters = (eps: Endpoint[], starters: Set<string>): Endpoint[] => (starters.size ? eps.map((e) => (starters.has(e.provider) && (e.status === "probation" || e.status === "registered") ? { ...e, starter: true } : e)) : eps);
