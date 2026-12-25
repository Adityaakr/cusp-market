/**
 * Provider referrals (rules.ts says when one counts, rewards.ts what it pays, config.ts how much):
 *
 *   GET  /v1/referrals/program                 the numbers: thresholds, share, rebate, caps (public)
 *   GET  /v1/referrals/leaderboard             providers with counted invites, ranked (public)
 *   GET  /v1/referrals/queue                   independent providers in the order CUSP looks at them for admission (public)
 *   GET  /v1/referrals/records                 counted referrals and their Solana Agent Registry record (public)
 *   GET  /cusp/outcomes/:hash.json             the exact JSON a record's file hash commits to (public)
 *   GET  /v1/referrals/:code                   who a code belongs to, for the invite page (public)
 *   POST /v1/referrals/:code/open              record that a network opened the invite link (public, once per network)
 *   POST /v1/referrals/claim                   { code }: the signed-in wallet accepts an invite (wallet session)
 *   GET  /v1/providers/:provider/referrals     its code, who invited it, whom it invited and where each stands (public)
 *   POST /v1/providers/:provider/referrals/code   make the provider's invite code if it has none (provider session)
 *   POST /v1/providers/:provider/agent         { asset }: the provider's own registry entry, checked on chain (provider session)
 *   POST /v1/admin/referrals/run               { now?, lookups?, send? }: the cron's work, now (admin)
 *   GET  /v1/admin/referrals/payouts           payouts not confirmed yet, for scripts/referral-payout.ts (admin)
 *   POST /v1/admin/referrals/payouts/claim     { id, previous, signature, last_valid_height } before it is sent (admin)
 *   POST /v1/admin/referrals/payouts/settle    { id, signature } once confirmed; checked on chain (admin)
 *   POST /v1/admin/referrals/records           { invitee, asset, signature }: a record was written (admin)
 */
import type { Context, Hono } from "hono";
import { AGENT_REGISTRY_8004_DEVNET, agentAccount, parseRegistration } from "@cusp/sdk/agent-onchain";
import { canonicalJson } from "@cusp/sdk/canonical";
import { sha256Hex } from "@cusp/sdk/receipt-v1";
import { z } from "zod";

import { isPubkey } from "../auth/tokens";
import { fees, type Env } from "../env";
import { ApiError, badRequest, notFound } from "../errors";
import { readJson } from "../http";
import { primaryMint } from "../payments/mints";
import { JsonRpc } from "../payments/solana";
import { REWARDS } from "./config";
import { runReferralRewards } from "./job";
import { dbStore } from "./payouts";
import { operatorQueue, recruiters } from "./standing";
import { CODE_RE, evaluate, LATE_CLAIM_MS, minRequests, newCode, normalCode, refreshReferrals, sameOwner, type ReferralRow } from "./rules";

type ReferralEnv = Env & { REFERRAL_MIN_REQUESTS?: string };

/** Invites listed per provider. */
const MAX_LISTED = 200;

/** A wallet is a provider once it registered on chain or one of its nodes connected. */
async function isProvider(db: D1Database, wallet: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM chain_providers WHERE provider = ?1 UNION ALL SELECT 1 FROM endpoints WHERE provider = ?1 LIMIT 1").bind(wallet).first());
}

async function nameOf(db: D1Database, provider: string): Promise<string | null> {
  const r = await db.prepare("SELECT COALESCE((SELECT name FROM chain_providers WHERE provider = ?1), (SELECT name FROM endpoints WHERE provider = ?1 ORDER BY last_seen DESC LIMIT 1)) AS name").bind(provider).first<{ name: string | null }>();
  return r?.name ?? null;
}

const REASONS: Record<string, string> = {
  same_network: "Not counted: accepted from a network the inviter also uses.",
  same_node: "Not counted: the same node serves both providers.",
  shared_funds: "Not counted: the same wallet funded both providers.",
};

/** One referral as the panels show it. */
export async function referralView(env: ReferralEnv, row: ReferralRow, other: string, now = Date.now()) {
  const e = await evaluate(env.DB, env, row, now);
  return {
    provider: other,
    name: await nameOf(env.DB, other),
    joined_at: row.claimed_at,
    state: e.state,
    reason: e.excluded ? (REASONS[e.excluded] ?? "Not counted.") : null,
    counted_at: e.countedAt,
    progress: { chain_status: e.progress.chainStatus, probation_passed: e.progress.probationPassed, correct_requests: e.progress.correctRequests, needed: e.progress.needed, recent_fault: e.progress.recentFault },
  };
}

/** What the pages say about the program: config.ts, plus CUSP's fee so the share can be read against it. */
export function programView(env: ReferralEnv) {
  return {
    cluster: env.CLUSTER ?? "devnet",
    currency: `${env.CLUSTER ?? "devnet"} USDC`,
    correct_requests: minRequests(env),
    threshold_tokens: REWARDS.thresholdTokens,
    share_bps: REWARDS.shareBps,
    share_days: REWARDS.shareDays,
    rebate_bps: REWARDS.rebateBps,
    rebate_days: REWARDS.rebateDays,
    fee_bps: fees(env).feeBps,
    cap_micro: REWARDS.capMicro.toString(),
    cap_days: REWARDS.capDays,
    min_payout_micro: REWARDS.minPayoutMicro.toString(),
    review_days: REWARDS.reviewDays,
    flag_lookback_days: REWARDS.flagLookbackDays,
    mint: primaryMint(env),
  };
}

/** What each invite has served and earned, by invited provider. */
async function rewardViews(db: D1Database, invitees: string[]) {
  const ids = JSON.stringify(invitees);
  const [state, work, paid, records] = await Promise.all([
    db.prepare("SELECT * FROM referral_rewards WHERE invitee IN (SELECT value FROM json_each(?))").bind(ids).all<{ invitee: string; active_at: number | null; started_at: number | null; ends_at: number | null; stopped_at: number | null; stop_reason: string | null }>(),
    db
      .prepare(
        `SELECT invitee, COALESCE(SUM(CASE WHEN left_out IS NULL AND voided_at IS NULL THEN tokens END), 0) AS tokens, COALESCE(SUM(CASE WHEN left_out IS NOT NULL OR voided_at IS NOT NULL THEN tokens END), 0) AS left_out,
                COALESCE(SUM(CASE WHEN voided_at IS NULL THEN share_e4 END), 0) AS share, COALESCE(SUM(CASE WHEN voided_at IS NULL THEN rebate_e4 END), 0) AS rebate
           FROM referral_work WHERE invitee IN (SELECT value FROM json_each(?)) GROUP BY invitee`,
      )
      .bind(ids)
      .all<{ invitee: string; tokens: number; left_out: number; share: number; rebate: number }>(),
    db
      .prepare("SELECT l.invitee, l.role, SUM(l.amount_micro) AS paid FROM referral_payout_lines l JOIN referral_payouts p ON p.id = l.payout WHERE p.paid_at IS NOT NULL AND l.invitee IN (SELECT value FROM json_each(?)) GROUP BY l.invitee, l.role")
      .bind(ids)
      .all<{ invitee: string; role: string; paid: number }>(),
    db.prepare("SELECT invitee, asset, signature, at FROM referral_records WHERE invitee IN (SELECT value FROM json_each(?))").bind(ids).all<{ invitee: string; asset: string; signature: string; at: number }>(),
  ]);
  const st = new Map(state.results.map((r) => [r.invitee, r]));
  const wk = new Map(work.results.map((r) => [r.invitee, r]));
  const pd = new Map(paid.results.map((r) => [`${r.invitee}|${r.role}`, r.paid]));
  const rc = new Map(records.results.map((r) => [r.invitee, r]));
  return (invitee: string) => {
    const s = st.get(invitee);
    const w = wk.get(invitee);
    const r = rc.get(invitee);
    return {
      tokens: w?.tokens ?? 0,
      threshold: REWARDS.thresholdTokens,
      /** Checked, but not from an independent buyer's own money, or taken back. */
      tokens_left_out: w?.left_out ?? 0,
      started_at: s?.started_at ?? null,
      ends_at: s?.ends_at ?? null,
      stopped_at: s?.stopped_at ?? null,
      stop_reason: s?.stop_reason ?? null,
      earned_micro: String(Math.floor((w?.share ?? 0) / 10_000)),
      paid_micro: String(pd.get(`${invitee}|referrer`) ?? 0),
      rebate: { from: s?.active_at ?? null, until: s?.active_at ? s.active_at + REWARDS.rebateDays * 86_400_000 : null, earned_micro: String(Math.floor((w?.rebate ?? 0) / 10_000)), paid_micro: String(pd.get(`${invitee}|invited`) ?? 0) },
      record: r ? { asset: r.asset, signature: r.signature, at: r.at } : null,
    };
  };
}

async function payoutsOf(db: D1Database, payee: string) {
  const { results } = await db
    .prepare(
      `SELECT p.day, p.amount_micro, p.signature, p.created_at, p.paid_at,
              (SELECT json_group_array(json_object('provider', l.invitee, 'role', l.role, 'tokens', l.tokens, 'basis_micro', CAST(l.basis_micro AS TEXT), 'amount_micro', CAST(l.amount_micro AS TEXT))) FROM referral_payout_lines l WHERE l.payout = p.id) AS lines
         FROM referral_payouts p WHERE p.payee = ? ORDER BY p.day DESC LIMIT 60`,
    )
    .bind(payee)
    .all<{ day: number; amount_micro: number; signature: string | null; created_at: number; paid_at: number | null; lines: string }>();
  return results.map((r) => ({ day: r.day, amount_micro: String(r.amount_micro), signature: r.paid_at ? r.signature : null, paid_at: r.paid_at, lines: JSON.parse(r.lines) as { provider: string; role: "referrer" | "invited"; tokens: number; basis_micro: string; amount_micro: string }[] }));
}

/** The record for one counted referral, exactly as its file hash commits to it (sdk/src/agent-registry.ts `CuspOutcome`). */
const outcomeOf = (r: { invitee: string; referrer: string; counted_at: number }, needed: number): string =>
  canonicalJson({ kind: "referral", lane: "spot", cuspProvider: r.referrer, invited: r.invitee, correctRequests: needed, at: Math.floor(r.counted_at / 1000) });

const ROW = "SELECT invitee, referrer, code, claimed_at, excluded, counted_at FROM referrals";

export function registerReferralRoutes<E extends { Bindings: Env }>(app: Hono<E>, auth: { session: (c: Context<E>) => Promise<string>; ipHash: (c: Context<E>) => Promise<string>; admin?: (c: Context<E>) => Promise<void>; houseProviders?: (env: Env) => Set<string> }): void {
  const codeParam = (c: Context<E>): string => {
    const code = normalCode(c.req.param("code") ?? "");
    if (!CODE_RE.test(code)) throw badRequest("invalid_code", "an invite code is 8 letters and digits");
    return code;
  };
  const ownerOf = async (db: D1Database, code: string): Promise<string> => {
    const r = await db.prepare("SELECT provider FROM referral_codes WHERE code = ?").bind(code).first<{ provider: string }>();
    if (!r) throw notFound("invite_not_found", "no provider has this invite code");
    return r.provider;
  };

  const admin = async (c: Context<E>) => {
    if (!auth.admin) throw notFound("route_not_found", "no such route");
    await auth.admin(c);
  };
  const rpcOf = (env: Env): JsonRpc => {
    const url = (env as Env & { SOLANA_RPC_URL?: string }).SOLANA_RPC_URL;
    if (!url) throw new ApiError(503, "server_error", "chain_unavailable", "this gateway cannot read the chain right now");
    return new JsonRpc(url, { retries: 2 });
  };

  // Fixed paths first: /v1/referrals/:code would take them.
  app.get("/v1/referrals/program", (c) => c.json(programView(c.env), 200, { "cache-control": "public, max-age=60" }));

  app.get("/v1/referrals/leaderboard", async (c) => {
    const all = await recruiters(c.env.DB);
    return c.json({ data: all.slice(0, 100).map((r) => ({ rank: r.rank, provider: r.provider, name: r.name, joined: r.joined, counted: r.counted, tokens: r.tokens, paid_micro: r.paidMicro })), total: all.length }, 200, { "cache-control": "public, max-age=30" });
  });

  app.get("/v1/referrals/queue", async (c) => {
    const q = await operatorQueue(c.env.DB, auth.houseProviders?.(c.env) ?? new Set());
    return c.json({ data: q.slice(0, 200).map((r, i) => ({ place: i + 1, provider: r.provider, name: r.name, status: r.status, stake_micro: r.stakeMicro, score_bps: r.scoreBps, models: r.models, counted: r.counted, priority: r.priority })) }, 200, { "cache-control": "public, max-age=30" });
  });

  app.get("/v1/referrals/records", async (c) => {
    const needed = minRequests(c.env as ReferralEnv);
    const { results } = await c.env.DB.prepare(
      `SELECT r.invitee, r.referrer, r.counted_at, a.asset, x.asset AS written_to, x.outcome, x.signature, x.at FROM referrals r LEFT JOIN provider_agents a ON a.provider = r.referrer LEFT JOIN referral_records x ON x.invitee = r.invitee
        WHERE r.counted_at IS NOT NULL AND r.excluded IS NULL ORDER BY r.counted_at LIMIT 500`,
    ).all<{ invitee: string; referrer: string; counted_at: number; asset: string | null; written_to: string | null; outcome: string | null; signature: string | null; at: number | null }>();
    return c.json({ data: results.map((r) => ({ invitee: r.invitee, referrer: r.referrer, asset: r.written_to ?? r.asset, outcome: r.outcome ?? outcomeOf(r, needed), signature: r.signature, written_at: r.at })) }, 200, { "cache-control": "no-store" });
  });

  app.get("/cusp/outcomes/:file", async (c) => {
    const m = /^([0-9a-f]{64})\.json$/.exec(c.req.param("file") ?? "");
    const row = m ? await c.env.DB.prepare("SELECT outcome FROM referral_records WHERE hash = ?").bind(m[1]).first<{ outcome: string }>() : null;
    if (!row) throw notFound("outcome_not_found", "no such record");
    return c.body(row.outcome, 200, { "content-type": "application/json", "cache-control": "public, max-age=86400, immutable" });
  });

  app.post("/v1/providers/:provider/agent", async (c) => {
    const provider = c.req.param("provider") ?? "";
    if (!isPubkey(provider)) throw badRequest("invalid_provider", "provider must be a wallet address");
    if ((await auth.session(c)) !== provider) throw new ApiError(403, "authentication_error", "not_your_provider", "sign in with this provider's own wallet");
    const { asset } = await readJson(c.req.raw, z.object({ asset: z.string().max(60).refine(isPubkey, "asset must be a registry entry's address") }));
    const account = await rpcOf(c.env).getAccountInfo(agentAccount(asset));
    const entry = account && account.owner === AGENT_REGISTRY_8004_DEVNET ? parseRegistration(asset, [account.data]) : null;
    if (!entry) throw badRequest("agent_not_found", "the Solana Agent Registry has no entry at this address on devnet");
    if (entry.owner !== provider) throw badRequest("agent_not_yours", "this entry belongs to another wallet");
    await c.env.DB.prepare("INSERT OR REPLACE INTO provider_agents (provider, asset, linked_at) VALUES (?, ?, ?)").bind(provider, asset, Date.now()).run();
    return c.json({ provider, asset });
  });

  app.post("/v1/admin/referrals/run", async (c) => {
    await admin(c);
    const b = await readJson(c.req.raw, z.object({ now: z.number().int().positive(), lookups: z.number().int().min(0).max(50), send: z.boolean() }).partial());
    await refreshReferrals(c.env.DB, c.env, b.now);
    return c.json(await runReferralRewards(c.env, b));
  });

  app.get("/v1/admin/referrals/payouts", async (c) => {
    await admin(c);
    return c.json({ mint: primaryMint(c.env), data: await dbStore(c.env.DB).open() }, 200, { "cache-control": "no-store" });
  });

  const sig = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/, "must be a transaction signature");
  app.post("/v1/admin/referrals/payouts/claim", async (c) => {
    await admin(c);
    const b = await readJson(c.req.raw, z.object({ id: z.string().max(60), previous: sig.nullable(), signature: sig, last_valid_height: z.number().int().positive() }));
    return c.json({ claimed: await dbStore(c.env.DB).claim({ id: b.id, signature: b.previous, payee: "", day: 0, amountMicro: "0", lastValidHeight: null }, b.signature, b.last_valid_height) });
  });

  /** A signature is taken as landed only when the chain says so. */
  const landed = async (env: Env, signature: string) => {
    const s = (await rpcOf(env).call<{ value: ({ err: unknown; confirmationStatus: string | null } | null)[] }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }])).value[0];
    if (!s || s.err || (s.confirmationStatus !== "confirmed" && s.confirmationStatus !== "finalized")) throw new ApiError(409, "invalid_request_error", "not_confirmed", "this transaction is not confirmed on chain");
  };
  app.post("/v1/admin/referrals/payouts/settle", async (c) => {
    await admin(c);
    const b = await readJson(c.req.raw, z.object({ id: z.string().max(60), signature: sig }));
    await landed(c.env, b.signature);
    await dbStore(c.env.DB).settle({ id: b.id, signature: b.signature, payee: "", day: 0, amountMicro: "0", lastValidHeight: null }, b.signature);
    return c.json({ settled: true });
  });

  app.post("/v1/admin/referrals/records", async (c) => {
    await admin(c);
    const b = await readJson(c.req.raw, z.object({ invitee: z.string().refine(isPubkey), asset: z.string().refine(isPubkey), signature: sig }));
    const r = await c.env.DB.prepare("SELECT invitee, referrer, counted_at FROM referrals WHERE invitee = ? AND counted_at IS NOT NULL AND excluded IS NULL").bind(b.invitee).first<{ invitee: string; referrer: string; counted_at: number }>();
    if (!r) throw notFound("referral_not_counted", "no counted referral for this provider");
    await landed(c.env, b.signature);
    const outcome = outcomeOf(r, minRequests(c.env as ReferralEnv));
    const hash = sha256Hex(new TextEncoder().encode(outcome));
    await c.env.DB.prepare("INSERT OR IGNORE INTO referral_records (invitee, asset, outcome, hash, signature, at) VALUES (?, ?, ?, ?, ?, ?)").bind(b.invitee, b.asset, outcome, hash, b.signature, Date.now()).run();
    return c.json({ invitee: b.invitee, hash });
  });

  app.get("/v1/referrals/:code", async (c) => {
    const code = codeParam(c);
    const provider = await ownerOf(c.env.DB, code);
    return c.json({ code, provider, name: await nameOf(c.env.DB, provider) });
  });

  app.post("/v1/referrals/:code/open", async (c) => {
    const code = codeParam(c);
    await ownerOf(c.env.DB, code);
    const r = await c.env.DB.prepare("INSERT OR IGNORE INTO referral_opens (code, ip_hash, at) VALUES (?, ?, ?)").bind(code, await auth.ipHash(c), Date.now()).run();
    return c.json({ code, first: !!r.meta.changes });
  });

  app.post("/v1/referrals/claim", async (c) => {
    const invitee = await auth.session(c);
    const body = await readJson(c.req.raw, z.object({ code: z.string().max(40) }));
    const code = normalCode(body.code);
    if (!CODE_RE.test(code)) throw badRequest("invalid_code", "an invite code is 8 letters and digits");
    const db = c.env.DB;
    const referrer = await ownerOf(db, code);
    if (referrer === invitee) throw badRequest("self_referral", "you cannot accept your own invite");
    const existing = await db.prepare("SELECT referrer FROM referrals WHERE invitee = ?").bind(invitee).first<{ referrer: string }>();
    if (existing) throw new ApiError(409, "invalid_request_error", "already_invited", existing.referrer === referrer ? "you already accepted this invite" : "this wallet already accepted another provider's invite");
    if (await db.prepare("SELECT 1 FROM referrals WHERE invitee = ? AND referrer = ?").bind(referrer, invitee).first()) throw badRequest("mutual_referral", "this provider joined through your invite, so you cannot join through theirs");
    // An invite is for someone starting out: not for a provider already past probation or serving for weeks.
    const chain = await db.prepare("SELECT status FROM chain_providers WHERE provider = ?").bind(invitee).first<{ status: string }>();
    if (chain?.status === "active") throw badRequest("already_active", "this provider finished probation before accepting an invite");
    const first = await db.prepare("SELECT MIN(created_at) AS at FROM requests WHERE provider = ?").bind(invitee).first<{ at: number | null }>();
    const now = Date.now();
    if (first?.at && first.at < now - LATE_CLAIM_MS) throw badRequest("invite_too_late", "an invite must be accepted within 14 days of first serving");
    const ip = await auth.ipHash(c);
    const excluded = await sameOwner(db, referrer, invitee, [ip]);
    const ins = await db.prepare("INSERT OR IGNORE INTO referrals (invitee, referrer, code, ip_hash, claimed_at, excluded) VALUES (?, ?, ?, ?, ?, ?)").bind(invitee, referrer, code, ip, now, excluded).run();
    if (!ins.meta.changes) throw new ApiError(409, "invalid_request_error", "already_invited", "this wallet already accepted an invite");
    const row = await db.prepare(`${ROW} WHERE invitee = ?`).bind(invitee).first<ReferralRow>();
    return c.json({ invitee, invited_by: await referralView(c.env, row!, referrer, now) });
  });

  app.get("/v1/providers/:provider/referrals", async (c) => {
    const provider = c.req.param("provider") ?? "";
    if (!isPubkey(provider)) throw badRequest("invalid_provider", "provider must be a wallet address");
    const db = c.env.DB;
    const now = Date.now();
    const [code, inviter, invites] = await Promise.all([
      db.prepare("SELECT code FROM referral_codes WHERE provider = ?").bind(provider).first<{ code: string }>(),
      db.prepare(`${ROW} WHERE invitee = ?`).bind(provider).first<ReferralRow>(),
      db.prepare(`${ROW} WHERE referrer = ? ORDER BY claimed_at DESC LIMIT ${MAX_LISTED}`).bind(provider).all<ReferralRow>(),
    ]);
    const opened = code ? await db.prepare("SELECT COUNT(*) AS n FROM referral_opens WHERE code = ?").bind(code.code).first<{ n: number }>() : null;
    const [views, invitedBy, rewards, payouts, ranked, agent] = await Promise.all([
      Promise.all(invites.results.map((r) => referralView(c.env, r, r.invitee, now))),
      inviter ? referralView(c.env, inviter, inviter.referrer, now) : null,
      rewardViews(db, [...invites.results.map((r) => r.invitee), provider]),
      payoutsOf(db, provider),
      recruiters(db),
      db.prepare("SELECT asset FROM provider_agents WHERE provider = ?").bind(provider).first<{ asset: string }>(),
    ]);
    const mine = ranked.find((r) => r.provider === provider) ?? null;
    const total = (k: "earned_micro" | "paid_micro") => invites.results.reduce((n, r) => n + BigInt(rewards(r.invitee)[k]), 0n).toString();
    return c.json(
      {
        provider,
        code: code?.code ?? null,
        needed: minRequests(c.env as ReferralEnv),
        program: programView(c.env),
        invited_by: invitedBy ? { ...invitedBy, rewards: rewards(provider) } : null,
        invites: views.map((v) => ({ ...v, rewards: rewards(v.provider) })),
        /** The recruiter badge: set once an invite counts. `priority` lists it first in the operator queue. */
        recruiter: mine ? { rank: mine.rank, of: ranked.length, counted: mine.counted, tokens: mine.tokens, priority: true } : null,
        earned_micro: total("earned_micro"),
        paid_micro: total("paid_micro"),
        payouts,
        agent: agent?.asset ?? null,
        totals: { opened: opened?.n ?? 0, joined: views.filter((v) => v.progress.chain_status !== null).length, counted: views.filter((v) => v.state === "counted").length },
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  app.post("/v1/providers/:provider/referrals/code", async (c) => {
    const provider = c.req.param("provider") ?? "";
    if (!isPubkey(provider)) throw badRequest("invalid_provider", "provider must be a wallet address");
    if ((await auth.session(c)) !== provider) throw new ApiError(403, "authentication_error", "not_your_provider", "sign in with this provider's own wallet");
    const db = c.env.DB;
    if (!(await isProvider(db, provider))) throw badRequest("not_a_provider", "register this wallet as a provider or connect a node first");
    const ip = await auth.ipHash(c);
    for (let i = 0; i < 5; i++) {
      const have = await db.prepare("SELECT code FROM referral_codes WHERE provider = ?").bind(provider).first<{ code: string }>();
      if (have) return c.json({ provider, code: have.code });
      // A clash with another provider's code (1 in 2^40) just tries again.
      await db.prepare("INSERT OR IGNORE INTO referral_codes (provider, code, ip_hash, created_at) VALUES (?, ?, ?, ?)").bind(provider, newCode(), ip, Date.now()).run();
    }
    throw new ApiError(500, "server_error", "code_failed", "could not make an invite code; try again");
  });
}
