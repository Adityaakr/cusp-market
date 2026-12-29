/**
 * Whose traffic a request is (migration 0025). CUSP's own checks buy answers like anyone else, so without a flag they
 * would set the speed figures the site shows. A request is internal when its account is in `internal_accounts`, or when
 * it says so itself with `x-cusp-traffic: internal`: anyone may send that, and all it does is leave the request out of
 * the public speed figures. It is billed, receipted and counted as served like any other.
 */
import type { Hono } from "hono";
import { z } from "zod";

import type { Env } from "./env";
import { readJson } from "./http";
import { speedOf } from "./network";

export type Traffic = "internal" | "warm";

export const TRAFFIC_HEADER = "x-cusp-traffic";
export const trafficHeader = (h: Headers): "internal" | undefined => (h.get(TRAFFIC_HEADER)?.trim().toLowerCase() === "internal" ? "internal" : undefined);

/** The requests.traffic value of a new row: what the request said, or internal when its account is CUSP's own. Two parameters: the traffic and the account. */
export const TRAFFIC_SQL = "COALESCE(?, (SELECT 'internal' FROM internal_accounts WHERE account = ?))";

/** Flag (or unflag) accounts as CUSP's own, with the requests they already made. */
export async function setInternal(db: D1Database, accounts: string[], internal: boolean, note: string | null, now = Date.now()): Promise<void> {
  const list = JSON.stringify(accounts);
  await db.batch([
    internal
      ? db.prepare("INSERT INTO internal_accounts (account, note, added_at) SELECT value, ?2, ?3 FROM json_each(?1) WHERE true ON CONFLICT (account) DO UPDATE SET note = COALESCE(?2, note)").bind(list, note, now)
      : db.prepare("DELETE FROM internal_accounts WHERE account IN (SELECT value FROM json_each(?))").bind(list),
    internal
      ? db.prepare("UPDATE requests SET traffic = 'internal' WHERE traffic IS NULL AND account IN (SELECT value FROM json_each(?))").bind(list)
      : db.prepare("UPDATE requests SET traffic = NULL WHERE traffic = 'internal' AND account IN (SELECT value FROM json_each(?))").bind(list),
    // The days /v1/stats keeps were added up with the old flags.
    db.prepare("DELETE FROM stats_days"),
  ]);
}

export function registerTrafficRoutes<E extends { Bindings: Env }>(app: Hono<E>, admin: (c: never) => Promise<void>): void {
  const account = z.string().regex(/^(x402:)?[1-9A-HJ-NP-Za-km-z]{32,44}$/, "an account is a wallet address, or x402:<wallet>");
  const schema = z.object({ accounts: z.array(account).min(1).max(100), internal: z.boolean().default(true), note: z.string().max(200).nullish() });
  app.post("/v1/admin/internal-accounts", async (c) => {
    await admin(c as never);
    const b = await readJson(c.req.raw, schema);
    await setInternal(c.env.DB, b.accounts, b.internal, b.note ?? null);
    return c.json({ accounts: b.accounts.length, internal: b.internal });
  });
  /** The same speed figures as the public ones, beside those over all traffic, our own checks included. */
  app.get("/v1/admin/network/speed", async (c) => {
    await admin(c as never);
    const [users, everything] = await Promise.all([speedOf(c.env.DB), speedOf(c.env.DB, { all: true })]);
    return c.json({ public: users, all_traffic: everything }, 200, { "cache-control": "no-store" });
  });
}
