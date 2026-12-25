/**
 * What a referral earns (config.ts has the numbers):
 *
 * - The referrer gets `shareBps` of what the invited provider earns, for `shareDays` days from the moment that provider
 *   is past probation and has served `thresholdTokens` tokens.
 * - The invited provider gets `rebateBps` of its own earnings back for `rebateDays` days after it passes probation: the
 *   same as a lower CUSP fee.
 *
 * Both come out of CUSP's fee on each request and together never pass it; the provider's pay is untouched. Only work
 * that the verifier recounted and passed, that nobody was refunded for, and that an independent buyer paid for with its
 * own money counts (origins.ts), toward the threshold and toward the rewards. Each request is written down once in
 * `referral_work`, counted or left out with the reason.
 *
 * Work refunded or flagged later is voided: it comes off the next payouts, across all of a referrer's invites. When the
 * verifier flags the provider, its rewards stop for good and the last days before the flag are voided as well.
 *
 * Accrual runs with the cron; `planPayouts` turns what is due into one row per wallet per UTC day, and payouts.ts sends
 * them.
 */
import { FAIL_FLAGS } from "../verifier/standing";
import { REWARDS, type RewardConfig } from "./config";
import type { Origins } from "./origins";
import { sameOwner, verifierAccounts, type ReferralRow } from "./rules";

const DAY_MS = 86_400_000;
const E4 = 10_000n;
/** Referrals looked at per cron run, longest-waiting first, and requests taken in per referral. */
const PER_RUN = 2;
const ROWS = 500;
/** Reads per referral and run: a page full of buyers nobody can place yet is read again without them. */
const PAGES = 3;
/** Unchecked requests older than this will not be checked any more: the verifier's feed keeps bodies for 7 days. */
const CHECK_WINDOW_MS = 14 * DAY_MS;
/** Wait this long past UTC midnight, as the developer share job does. */
const SETTLE_DELAY_MS = 30 * 60_000;

export type LeftOut = "own_wallet" | "same_network" | "shared_funds" | "free_credits" | "verifier";
export type StopReason = "flagged" | "suspended" | "same_owner";

/** CUSP's fee in basis points, from a request's stored offer terms (`feeBps` there is everything on top of the price). */
export function cuspFeeBps(offer: string | null): number {
  try {
    const o = JSON.parse(offer ?? "{}") as { feeBps?: number; devShareBps?: number; royaltyBps?: number };
    const n = (o.feeBps ?? 0) - (o.devShareBps ?? 0) - (o.royaltyBps ?? 0);
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** One request's rewards in 1/10000 micro-USDC. The share is served first; the two never pass the fee. */
export function split(basisMicro: bigint, feeMicro: bigint, bps: { share: number; rebate: number }): { share: bigint; rebate: bigint } {
  const min = (a: bigint, b: bigint) => (a < b ? a : b);
  const fee = feeMicro * E4;
  const share = min(basisMicro * BigInt(bps.share), fee);
  return { share, rebate: min(basisMicro * BigInt(bps.rebate), fee - share) };
}

interface State {
  active_at: number | null;
  started_at: number | null;
  ends_at: number | null;
  stopped_at: number | null;
}

export interface AccrueDeps {
  db: D1Database;
  env: { VERIFIER_ACCOUNTS?: string };
  origins: Origins;
  now?: number;
  cfg?: RewardConfig;
}

/** Why a provider's rewards must stop, or null: a proven fault, a failing flag on any of its endpoints, or suspension. */
async function flagOf(db: D1Database, provider: string, since: number, chainStatus: string | null): Promise<StopReason | null> {
  if (chainStatus === "suspended") return "suspended";
  if (await db.prepare("SELECT 1 FROM verifier_reports WHERE provider = ? AND kind = 'incident' AND at >= ? AND json_extract(body, '$.severity') = 'deterministic' LIMIT 1").bind(provider, since).first()) return "flagged";
  const { results } = await db.prepare("SELECT json_extract(body, '$.flags') AS flags FROM verifier_reports WHERE provider = ? AND kind = 'endpoint' AND at >= ?").bind(provider, since).all<{ flags: string | null }>();
  return results.some((r) => (JSON.parse(r.flags ?? "[]") as string[]).some((f) => FAIL_FLAGS[f])) ? "flagged" : null;
}

const void_ = (db: D1Database, now: number, reason: string, where: string, ...args: unknown[]) =>
  db.prepare(`UPDATE referral_work SET voided_at = ?, void_reason = ? WHERE voided_at IS NULL AND left_out IS NULL AND ${where}`).bind(now, reason, ...args).run();

const stop = (db: D1Database, invitee: string, now: number, reason: StopReason) => db.prepare("UPDATE referral_rewards SET stopped_at = ?, stop_reason = ? WHERE invitee = ? AND stopped_at IS NULL").bind(now, reason, invitee).run();

/** Take in one referral's newly checked work and move its rewards along. Returns the requests written down. */
export async function accrueOne(d: AccrueDeps, ref: Pick<ReferralRow, "invitee" | "referrer" | "claimed_at" | "excluded">): Promise<number> {
  const { db, origins } = d;
  const now = d.now ?? Date.now();
  const cfg = d.cfg ?? REWARDS;
  const { invitee, referrer } = ref;
  await db.prepare("INSERT INTO referral_rewards (invitee, worked_at) VALUES (?1, ?2) ON CONFLICT (invitee) DO UPDATE SET worked_at = ?2").bind(invitee, now).run();
  let s = (await db.prepare("SELECT active_at, started_at, ends_at, stopped_at FROM referral_rewards WHERE invitee = ?").bind(invitee).first<State>())!;

  // Work that turned out to be refunded, or to fail a later check, no longer counts, whether or not rewards still run.
  await void_(db, now, "refunded", "invitee = ? AND request_id IN (SELECT json_extract(body, '$.requestId') FROM verifier_reports WHERE provider = ? AND kind = 'credit')", invitee, invitee);
  await void_(db, now, "failed_check", "invitee = ? AND request_id IN (SELECT json_extract(body, '$.requestId') FROM verifier_reports WHERE provider = ? AND kind = 'audit' AND json_extract(body, '$.ok') = 0)", invitee, invitee);
  if (s.stopped_at !== null) return 0;

  const [mine, theirs] = await Promise.all([origins.funders(referrer), origins.funders(invitee)]);
  let excluded = ref.excluded ?? (await sameOwner(db, referrer, invitee));
  if (!excluded && mine && theirs && (mine.includes(invitee) || theirs.includes(referrer) || mine.some((f) => theirs.includes(f)))) excluded = "shared_funds";
  if (excluded) {
    // One owner on both sides: nothing was ever earned.
    await db.prepare("UPDATE referrals SET excluded = ? WHERE invitee = ? AND excluded IS NULL").bind(excluded, invitee).run();
    await stop(db, invitee, now, "same_owner");
    await void_(db, now, "same_owner", "invitee = ?", invitee);
    return 0;
  }

  const chain = await db.prepare("SELECT status FROM chain_providers WHERE provider = ?").bind(invitee).first<{ status: string }>();
  if (s.active_at === null && chain?.status === "active") {
    await db.prepare("UPDATE referral_rewards SET active_at = ? WHERE invitee = ? AND active_at IS NULL").bind(now, invitee).run();
    s = { ...s, active_at: now };
  }
  // Before the first reward can accrue there is nothing to stop: probation itself deals with a failing provider.
  if (s.active_at !== null) {
    const flag = await flagOf(db, invitee, s.active_at, chain?.status ?? null);
    if (flag) {
      await stop(db, invitee, now, flag);
      await void_(db, now, "flagged", "invitee = ? AND at >= ?", invitee, now - cfg.flagLookbackDays * DAY_MS);
      return 0;
    }
  }
  // Whose money a buyer spends can only be judged once both sides' own funders are known.
  if (!mine || !theirs) return 0;

  /** Buyers whose wallets or funders are not known yet: their requests wait, and must not hold up anyone else's. */
  const waiting = new Set<string>();
  const page = () =>
    db
      .prepare(
        `SELECT r.id, r.account, k.account AS key_owner, r.created_at, r.billed_micro, r.provider_micro, r.prompt_tokens, r.completion_tokens, r.offer
           FROM requests r LEFT JOIN api_keys k ON k.hash = r.key_hash
          WHERE r.provider = ?1 AND r.created_at >= ?2 AND r.status = 'ok' AND CAST(r.billed_micro AS INTEGER) > 0
            AND r.id IN (SELECT json_extract(body, '$.requestId') FROM verifier_reports WHERE provider = ?1 AND kind = 'audit' AND json_extract(body, '$.method') = 'recount' AND json_extract(body, '$.ok') = 1 AND at >= ?2)
            AND r.id NOT IN (SELECT json_extract(body, '$.requestId') FROM verifier_reports WHERE provider = ?1 AND (kind = 'credit' OR (kind = 'audit' AND json_extract(body, '$.ok') = 0)) AND json_extract(body, '$.requestId') IS NOT NULL)
            AND r.id NOT IN (SELECT request_id FROM referral_work WHERE invitee = ?1)
            AND r.account NOT IN (SELECT value FROM json_each(?3))
          ORDER BY r.created_at LIMIT ${ROWS}`,
      )
      .bind(invitee, Math.max(ref.claimed_at, now - CHECK_WINDOW_MS), JSON.stringify([...waiting]))
      .all<{ id: string; account: string; key_owner: string | null; created_at: number; billed_micro: string; provider_micro: string; prompt_tokens: number | null; completion_tokens: number | null; offer: string | null }>();

  const verifiers = new Set(verifierAccounts(d.env));
  const sides = new Set([referrer, invitee]);
  const funds = new Set([...mine, ...theirs, ...sides]);
  const { results: nets } = await db
    .prepare("SELECT ip_hash FROM accounts WHERE id IN (?1, ?2) AND ip_hash IS NOT NULL UNION SELECT ip_hash FROM referral_codes WHERE provider IN (?1, ?2) UNION SELECT ip_hash FROM provider_funds WHERE provider IN (?1, ?2) UNION SELECT ip_hash FROM referrals WHERE invitee IN (?1, ?2)")
    .bind(referrer, invitee)
    .all<{ ip_hash: string }>();
  const networks = JSON.stringify(nets.map((n) => n.ip_hash));

  /** How much more of an account's spend is its own money. Not set for one that only ever spends its own. */
  const own = new Map<string, bigint>();
  /** The verdict on a buyer: why nothing it buys counts, or null when it does. */
  const verdicts = new Map<string, Promise<{ why: LeftOut | null } | "unknown">>();
  const judge = async (account: string, keyOwner: string | null): Promise<{ why: LeftOut | null } | "unknown"> => {
    const no = (why: LeftOut) => ({ why });
    if (verifiers.has(account)) return no("verifier");
    const b = await origins.buyer(account, keyOwner);
    if (!b) return "unknown";
    if (b.wallets.some((w) => sides.has(w))) return no("own_wallet");
    if (b.wallets.length && (await db.prepare(`SELECT 1 FROM accounts WHERE id IN (SELECT value FROM json_each(?)) AND ip_hash IN (SELECT value FROM json_each(?)) LIMIT 1`).bind(JSON.stringify(b.wallets), networks).first())) return no("same_network");
    if (!b.ownMoney && !own.has(account)) {
      const used = await db.prepare("SELECT COALESCE(SUM(billed_micro), 0) AS n FROM referral_work WHERE account = ? AND left_out IS NULL").bind(account).first<{ n: number }>();
      own.set(account, (await origins.paidIn(account)) - BigInt(used?.n ?? 0));
    }
    // Nothing paid in: no need to look at the chain.
    if ((own.get(account) ?? 1n) <= 0n) return no("free_credits");
    for (const w of b.wallets) {
      const from = await origins.funders(w);
      if (!from) return "unknown";
      if (from.some((f) => funds.has(f)) || mine.includes(w) || theirs.includes(w)) return no("shared_funds");
    }
    return { why: null };
  };

  const rows: Record<string, string | number | null>[] = [];
  const taken = new Set<string>();
  for (let n = 0; n < PAGES; n++) {
    const { results } = await page();
    const before = waiting.size;
    for (const r of results) {
      if (taken.has(r.id)) continue;
      const key = `${r.account}|${r.key_owner ?? ""}`;
      if (!verdicts.has(key)) verdicts.set(key, judge(r.account, r.key_owner));
      const v = await verdicts.get(key)!;
      if (v === "unknown") {
        waiting.add(r.account); // looked at again on a later run
        continue;
      }
      taken.add(r.id);
      const billed = BigInt(r.billed_micro);
      const basis = BigInt(r.provider_micro || "0");
      let why = v.why;
      const left = own.get(r.account);
      if (!why && left !== undefined) {
        if (billed > left) why = "free_credits";
        else own.set(r.account, left - billed);
      }
      const fee = (basis * BigInt(cuspFeeBps(r.offer)) + E4 - 1n) / E4;
      const at = r.created_at;
      const pay = why
        ? { share: 0n, rebate: 0n }
        : split(basis, fee, {
            share: s.started_at !== null && at >= s.started_at && at < s.ends_at! ? cfg.shareBps : 0,
            rebate: s.active_at !== null && at >= s.active_at && at < s.active_at + cfg.rebateDays * DAY_MS ? cfg.rebateBps : 0,
          });
      rows.push({ id: r.id, account: r.account, at, tokens: (r.prompt_tokens ?? 0) + (r.completion_tokens ?? 0), billed: Number(billed), basis: Number(basis), fee: Number(fee), share: Number(pay.share), rebate: Number(pay.rebate), why });
    }
    if (results.length < ROWS || waiting.size === before) break;
  }
  if (rows.length)
    await db
      .prepare(
        `INSERT OR IGNORE INTO referral_work (request_id, invitee, account, at, tokens, billed_micro, basis_micro, fee_micro, share_e4, rebate_e4, left_out)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.account'), json_extract(value, '$.at'), json_extract(value, '$.tokens'), json_extract(value, '$.billed'), json_extract(value, '$.basis'), json_extract(value, '$.fee'), json_extract(value, '$.share'), json_extract(value, '$.rebate'), json_extract(value, '$.why') FROM json_each(?)`,
      )
      .bind(invitee, JSON.stringify(rows))
      .run();

  if (s.started_at === null && s.active_at !== null && chain?.status === "active") {
    const t = await db.prepare("SELECT COALESCE(SUM(tokens), 0) AS n FROM referral_work WHERE invitee = ? AND left_out IS NULL AND voided_at IS NULL").bind(invitee).first<{ n: number }>();
    if ((t?.n ?? 0) >= cfg.thresholdTokens) await db.prepare("UPDATE referral_rewards SET started_at = ?, ends_at = ? WHERE invitee = ? AND started_at IS NULL").bind(now, now + cfg.shareDays * DAY_MS, invitee).run();
  }
  return rows.length;
}

/** The cron's turn: the referrals looked at longest ago. */
export async function accrueReferrals(d: AccrueDeps): Promise<number> {
  const { results } = await d.db
    .prepare(`SELECT r.invitee, r.referrer, r.claimed_at, r.excluded FROM referrals r LEFT JOIN referral_rewards w ON w.invitee = r.invitee WHERE r.excluded IS NULL OR w.stopped_at IS NULL AND w.invitee IS NOT NULL ORDER BY COALESCE(w.worked_at, 0) LIMIT ${PER_RUN}`)
    .all<Pick<ReferralRow, "invitee" | "referrer" | "claimed_at" | "excluded">>();
  let n = 0;
  for (const r of results) n += await accrueOne(d, r);
  return n;
}

export interface Due {
  invitee: string;
  role: "referrer" | "invited";
  payee: string;
  tokens: number;
  basis: number;
  /** Micro-USDC: earned to date less everything already in a payout. Negative after work was taken back. */
  amount: bigint;
}

/** What each referral has earned beyond what its payouts already hold, for work served before `before`. */
export async function dueLines(db: D1Database, before: number): Promise<Due[]> {
  const [work, done] = await Promise.all([
    db
      .prepare(
        `SELECT s.invitee, r.referrer, COALESCE(SUM(w.share_e4), 0) AS share, COALESCE(SUM(w.rebate_e4), 0) AS rebate,
                COALESCE(SUM(CASE WHEN w.share_e4 > 0 THEN w.tokens END), 0) AS share_tokens, COALESCE(SUM(CASE WHEN w.share_e4 > 0 THEN w.basis_micro END), 0) AS share_basis,
                COALESCE(SUM(CASE WHEN w.rebate_e4 > 0 THEN w.tokens END), 0) AS rebate_tokens, COALESCE(SUM(CASE WHEN w.rebate_e4 > 0 THEN w.basis_micro END), 0) AS rebate_basis
           FROM referral_rewards s JOIN referrals r ON r.invitee = s.invitee
           LEFT JOIN referral_work w ON w.invitee = s.invitee AND w.left_out IS NULL AND w.voided_at IS NULL AND w.at < ?
          GROUP BY s.invitee`,
      )
      .bind(before)
      .all<{ invitee: string; referrer: string; share: number; rebate: number; share_tokens: number; share_basis: number; rebate_tokens: number; rebate_basis: number }>(),
    db.prepare("SELECT invitee, role, SUM(amount_micro) AS amount, SUM(tokens) AS tokens, SUM(basis_micro) AS basis FROM referral_payout_lines GROUP BY invitee, role").all<{ invitee: string; role: string; amount: number; tokens: number; basis: number }>(),
  ]);
  const paid = new Map(done.results.map((r) => [`${r.invitee}|${r.role}`, r]));
  return work.results.flatMap((r) =>
    (["referrer", "invited"] as const).flatMap((role) => {
      const p = paid.get(`${r.invitee}|${role}`);
      const [e4, tokens, basis] = role === "referrer" ? [r.share, r.share_tokens, r.share_basis] : [r.rebate, r.rebate_tokens, r.rebate_basis];
      const amount = BigInt(e4) / E4 - BigInt(p?.amount ?? 0);
      return amount === 0n ? [] : [{ invitee: r.invitee, role, payee: role === "referrer" ? r.referrer : r.invitee, tokens: tokens - (p?.tokens ?? 0), basis: basis - (p?.basis ?? 0), amount }];
    }),
  );
}

/** The first UTC day whose work is still under review: everything served before it can be paid. */
export const payableBefore = (now: number, cfg: RewardConfig = REWARDS): number => Math.floor((now - SETTLE_DELAY_MS) / DAY_MS) - cfg.reviewDays;

/**
 * Write down what is due, one payout per wallet per UTC day. What was taken back from one invite comes off the
 * referrer's others; a total under the minimum, or above the referrer's cap, waits. Safe to run at any time and twice at
 * once: a wallet has one payout a day, and one made from figures another run has since paid is not stored.
 */
export async function planPayouts(db: D1Database, now = Date.now(), cfg: RewardConfig = REWARDS): Promise<{ payee: string; day: number; amountMicro: bigint }[]> {
  const day = payableBefore(now, cfg);
  const [due, before] = await Promise.all([
    dueLines(db, day * DAY_MS),
    db
      .prepare(
        `SELECT p.payee, COUNT(DISTINCT p.id) AS n, MAX(p.day) AS last, COALESCE(SUM(CASE WHEN l.role = 'referrer' AND p.day > ? THEN l.amount_micro END), 0) AS recent
           FROM referral_payouts p JOIN referral_payout_lines l ON l.payout = p.id GROUP BY p.payee`,
      )
      .bind(day - cfg.capDays)
      .all<{ payee: string; n: number; last: number; recent: number }>(),
  ]);
  const had = new Map(before.results.map((r) => [r.payee, r]));
  const by = new Map<string, Due[]>();
  for (const l of due) by.set(l.payee, [...(by.get(l.payee) ?? []), l]);
  const out: { payee: string; day: number; amountMicro: bigint }[] = [];
  for (const [payee, lines] of by) {
    const h = had.get(payee);
    if (h && h.last >= day) continue;
    // Take-backs first, then shares while the cap has room.
    let room = cfg.capMicro - BigInt(h?.recent ?? 0);
    const kept: Due[] = [];
    for (const l of lines.sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : a.invitee < b.invitee ? -1 : 1))) {
      if (l.role !== "referrer") kept.push(l);
      else {
        const amount = l.amount <= 0n ? l.amount : l.amount < room ? l.amount : room > 0n ? room : 0n;
        room -= amount;
        if (amount !== 0n) kept.push({ ...l, amount });
      }
    }
    const total = kept.reduce((n, l) => n + l.amount, 0n);
    if (total < cfg.minPayoutMicro) continue;
    const id = crypto.randomUUID();
    const res = await db.batch([
      db
        .prepare("INSERT OR IGNORE INTO referral_payouts (id, payee, day, amount_micro, created_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM referral_payouts WHERE payee = ?2) = ?6 RETURNING id")
        .bind(id, payee, day, Number(total), now, h?.n ?? 0),
      ...kept.map((l) =>
        db
          .prepare("INSERT OR IGNORE INTO referral_payout_lines (payout, invitee, role, day, tokens, basis_micro, amount_micro) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM referral_payouts WHERE id = ?1)")
          .bind(id, l.invitee, l.role, day, l.tokens, l.basis, Number(l.amount)),
      ),
    ]);
    if (res[0]?.results.length) out.push({ payee, day, amountMicro: total });
  }
  return out;
}
