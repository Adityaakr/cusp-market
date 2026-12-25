/**
 * Who has invited providers that count: the leaderboard, the recruiter badge, and the priority that gives a place in the
 * operator queue. Read from the referrals themselves; money never decides a place.
 */
export interface Recruiter {
  provider: string;
  name: string | null;
  joined: number;
  counted: number;
  /** Tokens their counted invites served to independent buyers, checked by the verifier. */
  tokens: number;
  paidMicro: string;
  rank: number;
}

const NAME = (col: string) => `COALESCE((SELECT name FROM chain_providers WHERE provider = ${col}), (SELECT name FROM endpoints WHERE provider = ${col} ORDER BY last_seen DESC LIMIT 1))`;

/** Every referrer with a counted invite, best first: counted invites, then the tokens those served, then who was first. */
export async function recruiters(db: D1Database): Promise<Recruiter[]> {
  const { results } = await db
    .prepare(
      `SELECT r.referrer AS provider, ${NAME("r.referrer")} AS name, SUM(EXISTS (SELECT 1 FROM chain_providers c WHERE c.provider = r.invitee)) AS joined,
              SUM(r.counted_at IS NOT NULL AND r.excluded IS NULL) AS counted, MIN(CASE WHEN r.excluded IS NULL THEN r.counted_at END) AS first,
              COALESCE(SUM(CASE WHEN r.counted_at IS NOT NULL AND r.excluded IS NULL THEN (SELECT SUM(w.tokens) FROM referral_work w WHERE w.invitee = r.invitee AND w.left_out IS NULL AND w.voided_at IS NULL) END), 0) AS tokens,
              COALESCE((SELECT SUM(l.amount_micro) FROM referral_payout_lines l JOIN referral_payouts p ON p.id = l.payout WHERE p.payee = r.referrer AND l.role = 'referrer' AND p.paid_at IS NOT NULL), 0) AS paid
         FROM referrals r GROUP BY r.referrer HAVING counted > 0 ORDER BY counted DESC, tokens DESC, first LIMIT 500`,
    )
    .all<{ provider: string; name: string | null; joined: number; counted: number; tokens: number; paid: number }>();
  return results.map((r, i) => ({ provider: r.provider, name: r.name, joined: r.joined, counted: r.counted, tokens: r.tokens, paidMicro: String(r.paid), rank: i + 1 }));
}

export interface QueuedOperator {
  provider: string;
  name: string;
  status: string;
  stakeMicro: string;
  scoreBps: number | null;
  models: string[];
  counted: number;
  /** Has a counted invite: listed before everyone without one. */
  priority: boolean;
}

const STATUS_ORDER: Record<string, number> = { active: 0, probation: 1, registered: 2 };

/**
 * Independent providers on chain, in the order CUSP looks at them when it admits invited operators: those with counted
 * invites first, then the further along, the better scored and the more staked. A place here admits nobody by itself.
 */
export async function operatorQueue(db: D1Database, house: Set<string>): Promise<QueuedOperator[]> {
  const [{ results }, rec] = await Promise.all([
    db
      .prepare(
        `SELECT c.provider, c.name, c.status, c.stake_micro, MAX(e.score_bps) AS score, group_concat(DISTINCT e.model) AS models
           FROM chain_providers c LEFT JOIN endpoints e ON e.provider = c.provider WHERE c.status IN ('registered', 'probation', 'active') GROUP BY c.provider`,
      )
      .all<{ provider: string; name: string; status: string; stake_micro: string; score: number | null; models: string | null }>(),
    recruiters(db),
  ]);
  const counted = new Map(rec.map((r) => [r.provider, r.counted]));
  return results
    .filter((r) => !house.has(r.provider))
    .map((r) => ({ provider: r.provider, name: r.name, status: r.status, stakeMicro: r.stake_micro, scoreBps: r.score, models: r.models?.split(",") ?? [], counted: counted.get(r.provider) ?? 0, priority: (counted.get(r.provider) ?? 0) > 0 }))
    .sort((a, b) => Number(b.priority) - Number(a.priority) || (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || (b.scoreBps ?? 0) - (a.scoreBps ?? 0) || Number(BigInt(b.stakeMicro) - BigInt(a.stakeMicro)) || (a.provider < b.provider ? -1 : 1));
}
