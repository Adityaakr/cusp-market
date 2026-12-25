/**
 * Provider referrals (rules.ts says when one counts):
 *
 *   GET  /v1/referrals/:code                   who a code belongs to, for the invite page (public)
 *   POST /v1/referrals/:code/open              record that a network opened the invite link (public, once per network)
 *   POST /v1/referrals/claim                   { code }: the signed-in wallet accepts an invite (wallet session)
 *   GET  /v1/providers/:provider/referrals     its code, who invited it, whom it invited and where each stands (public)
 *   POST /v1/providers/:provider/referrals/code   make the provider's invite code if it has none (provider session)
 *
 * Referrals are only tracked: no route here pays, credits or promises anything.
 */
import type { Context, Hono } from "hono";
import { z } from "zod";

import { isPubkey } from "../auth/tokens";
import type { Env } from "../env";
import { ApiError, badRequest, notFound } from "../errors";
import { readJson } from "../http";
import { CODE_RE, evaluate, LATE_CLAIM_MS, minRequests, newCode, normalCode, sameOwner, type ReferralRow } from "./rules";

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

const ROW = "SELECT invitee, referrer, code, claimed_at, excluded, counted_at FROM referrals";

export function registerReferralRoutes<E extends { Bindings: Env }>(app: Hono<E>, auth: { session: (c: Context<E>) => Promise<string>; ipHash: (c: Context<E>) => Promise<string> }): void {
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
    const views = await Promise.all(invites.results.map((r) => referralView(c.env, r, r.invitee, now)));
    return c.json(
      {
        provider,
        code: code?.code ?? null,
        needed: minRequests(c.env as ReferralEnv),
        invited_by: inviter ? await referralView(c.env, inviter, inviter.referrer, now) : null,
        invites: views,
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
