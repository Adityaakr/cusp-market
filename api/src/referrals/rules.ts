/**
 * When a provider referral counts. A referral is tracked from the moment the invited wallet
 * accepts an invite, and counts once the invited provider:
 *
 *   1. has finished probation on chain (its Provider account is Active, as last synced into chain_providers),
 *   2. has served REFERRAL_MIN_REQUESTS correct requests to real buyers: answered and billed, from an account that is
 *      neither the invited provider, the inviter nor one of the verifier's own, and not flagged by the verifier (a
 *      failed audit or a usage recount), and
 *   3. has no deterministic verifier incident in the last 30 days.
 *
 * An invite to oneself is refused. One between wallets that look like the same owner (the same network, or the same
 * node serving both, or the same funds: rewards.ts) is kept on record but marked excluded, and never counts. What a
 * referral pays is in rewards.ts.
 */

/** Correct requests from real buyers before a referral counts, unless REFERRAL_MIN_REQUESTS says otherwise. */
export const DEFAULT_MIN_REQUESTS = 100;
/** A deterministic incident this recent holds a referral back. */
export const FAULT_HOLD_MS = 30 * 86_400_000;
/** An invite can be accepted only by a wallet that started serving at most this long ago. */
export const LATE_CLAIM_MS = 14 * 86_400_000;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 8;
export const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

export function newCode(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(rand(CODE_LENGTH), (b) => CROCKFORD[b & 31]).join("");
}

/** Codes are typed by people: case, spaces and the letters people mistake for digits do not matter. */
export function normalCode(s: string): string {
  return s.trim().toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

export function minRequests(env: { REFERRAL_MIN_REQUESTS?: string }): number {
  const n = Number(env.REFERRAL_MIN_REQUESTS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MIN_REQUESTS;
}

/** The account keep-warm requests are logged under (capacity/keep-warm.ts). Not a wallet, so nobody can sign in as it. */
export const WARM_ACCOUNT = "cusp:warm";
/** The accounts CUSP itself tests and warms nodes from: never organic traffic, whatever is being counted. */
export const verifierAccounts = (env: { VERIFIER_ACCOUNTS?: string }): string[] => [...(env.VERIFIER_ACCOUNTS ?? "").split(",").map((s) => s.trim()).filter(Boolean), WARM_ACCOUNT];

export type Exclusion = "same_network" | "same_node" | "shared_funds";

/** Every network a wallet is known from: its sign-up, its invite code, devnet funds it claimed, invites it accepted. */
async function networksOf(db: D1Database, wallet: string): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT ip_hash FROM accounts WHERE id = ?1 AND ip_hash IS NOT NULL
       UNION SELECT ip_hash FROM referral_codes WHERE provider = ?1
       UNION SELECT ip_hash FROM provider_funds WHERE provider = ?1
       UNION SELECT ip_hash FROM referrals WHERE invitee = ?1`,
    )
    .bind(wallet)
    .all<{ ip_hash: string }>();
  return new Set(results.map((r) => r.ip_hash));
}

/** Receipt keys that registered for, or served, a provider. */
async function nodesOf(db: D1Database, provider: string): Promise<Set<string>> {
  const [eps, chain] = await Promise.all([
    db.prepare("SELECT DISTINCT signer FROM endpoints WHERE provider = ?").bind(provider).all<{ signer: string }>(),
    db.prepare("SELECT signers FROM chain_providers WHERE provider = ?").bind(provider).first<{ signers: string }>(),
  ]);
  const out = new Set(eps.results.map((r) => r.signer));
  try {
    for (const s of JSON.parse(chain?.signers ?? "[]") as unknown[]) if (typeof s === "string") out.add(s);
  } catch {
    /* a malformed row adds nothing */
  }
  return out;
}

/** Why two wallets look like one owner, or null. `extra` is a network seen now, such as the one accepting the invite. */
export async function sameOwner(db: D1Database, referrer: string, invitee: string, extra: string[] = []): Promise<Exclusion | null> {
  const [a, b, na, nb] = await Promise.all([networksOf(db, referrer), networksOf(db, invitee), nodesOf(db, referrer), nodesOf(db, invitee)]);
  for (const n of [...b, ...extra]) if (a.has(n)) return "same_network";
  for (const s of nb) if (na.has(s)) return "same_node";
  return null;
}

export interface Progress {
  /** chain_providers.status, or null before the invited wallet registered. */
  chainStatus: string | null;
  probationPassed: boolean;
  correctRequests: number;
  needed: number;
  /** A deterministic verifier incident in the last 30 days. */
  recentFault: boolean;
}

/** Answered, billed requests to the invited provider from real buyers that the verifier did not flag. */
export async function correctRequests(db: D1Database, invitee: string, referrer: string, verifiers: string[]): Promise<number> {
  const skip = [invitee, referrer, ...verifiers];
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM requests
        WHERE provider = ?1 AND status = 'ok' AND CAST(billed_micro AS INTEGER) > 0
          AND account NOT IN (${skip.map((_, i) => `?${i + 2}`).join(", ")})
          AND id NOT IN (SELECT json_extract(body, '$.requestId') FROM verifier_reports
                          WHERE provider = ?1 AND (kind = 'credit' OR (kind = 'audit' AND json_extract(body, '$.ok') = 0)) AND json_extract(body, '$.requestId') IS NOT NULL)`,
    )
    .bind(invitee, ...skip)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export async function progressOf(db: D1Database, env: { REFERRAL_MIN_REQUESTS?: string; VERIFIER_ACCOUNTS?: string }, invitee: string, referrer: string, now = Date.now()): Promise<Progress> {
  const [chain, n, fault] = await Promise.all([
    db.prepare("SELECT status FROM chain_providers WHERE provider = ?").bind(invitee).first<{ status: string }>(),
    correctRequests(db, invitee, referrer, verifierAccounts(env)),
    db.prepare("SELECT 1 FROM verifier_reports WHERE provider = ? AND kind = 'incident' AND at > ? AND json_extract(body, '$.severity') = 'deterministic' LIMIT 1").bind(invitee, now - FAULT_HOLD_MS).first(),
  ]);
  return { chainStatus: chain?.status ?? null, probationPassed: chain?.status === "active", correctRequests: n, needed: minRequests(env), recentFault: !!fault };
}

export const meetsBar = (p: Progress): boolean => p.probationPassed && p.correctRequests >= p.needed && !p.recentFault;

export type ReferralState = "not_registered" | "waiting" | "counted" | "not_counted";

export interface ReferralRow {
  invitee: string;
  referrer: string;
  code: string;
  claimed_at: number;
  excluded: string | null;
  counted_at: number | null;
}

/**
 * Where a referral stands, and records the moment it first counts. A referral excluded as one owner never counts, even
 * one that counted before the evidence appeared; one that counted stays counted if the provider later slips.
 */
export async function evaluate(db: D1Database, env: { REFERRAL_MIN_REQUESTS?: string; VERIFIER_ACCOUNTS?: string }, row: ReferralRow, now = Date.now()): Promise<{ state: ReferralState; progress: Progress; excluded: string | null; countedAt: number | null }> {
  let excluded = row.excluded;
  if (!excluded) {
    const why = await sameOwner(db, row.referrer, row.invitee);
    if (why) {
      excluded = why;
      await db.prepare("UPDATE referrals SET excluded = ? WHERE invitee = ? AND excluded IS NULL").bind(why, row.invitee).run();
    }
  }
  const progress = await progressOf(db, env, row.invitee, row.referrer, now);
  let countedAt = row.counted_at;
  if (!excluded && countedAt === null && meetsBar(progress)) {
    countedAt = now;
    await db.prepare("UPDATE referrals SET counted_at = ? WHERE invitee = ? AND counted_at IS NULL").bind(now, row.invitee).run();
  }
  const state: ReferralState = excluded ? "not_counted" : countedAt !== null ? "counted" : progress.chainStatus === null ? "not_registered" : "waiting";
  return { state, progress, excluded, countedAt };
}

/** Scheduled: look again at every referral that has not counted yet, so counted_at is set even when nobody looks. */
export async function refreshReferrals(db: D1Database, env: { REFERRAL_MIN_REQUESTS?: string; VERIFIER_ACCOUNTS?: string }, now = Date.now()): Promise<number> {
  const { results } = await db.prepare("SELECT invitee, referrer, code, claimed_at, excluded, counted_at FROM referrals WHERE excluded IS NULL AND counted_at IS NULL ORDER BY claimed_at LIMIT 500").all<ReferralRow>();
  let counted = 0;
  const starters: string[] = [];
  for (const r of results) {
    const e = await evaluate(db, env, r, now);
    if (e.state === "counted") counted++;
    else if (e.state === "waiting" && !e.progress.probationPassed && !e.progress.recentFault && e.progress.correctRequests < e.progress.needed) starters.push(r.invitee);
  }
  // Who the router prefers in a near tie until the referral has its requests (route.ts STARTER_WEIGHT).
  await db.prepare("UPDATE referrals SET starter = invitee IN (SELECT value FROM json_each(?1)) WHERE starter != (invitee IN (SELECT value FROM json_each(?1)))").bind(JSON.stringify(starters)).run();
  return counted;
}
