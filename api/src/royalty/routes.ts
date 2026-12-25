/**
 * Developer vaults on the gateway's API: what each model build's vault holds on chain and how it was funded
 * (`GET /v1/dev/vaults`), each day's usage leaf file (`GET /v1/anchors/usage/{epoch}.json`, whose sha256 is the
 * anchor's leaves_hash), and an admin trigger for the daily job (`POST /v1/admin/dev-vaults/run`).
 */
import type { Context, Hono } from "hono";
import { z } from "zod";

import type { Env } from "../env";
import { notFound } from "../errors";
import { readJson } from "../http";
import { JsonRpc } from "../payments/solana";
import { CUSP_V2_PROGRAM } from "../anchor/receipts";
import { fundDeps, fundDevVaults, vaultsView } from "./vaults";

type ChainEnv = Env & { SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string };

export function registerRoyaltyRoutes<E extends { Bindings: Env }>(app: Hono<E>, requireAdmin: (c: Context<E>) => Promise<void>): void {
  app.get("/v1/dev/vaults", async (c) => {
    const env = c.env as ChainEnv;
    const view = await vaultsView(env.DB, env.SOLANA_RPC_URL ? new JsonRpc(env.SOLANA_RPC_URL) : null, env.CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM);
    return c.json({ ...view, chain: env.SOLANA_RPC_URL ? "read" : "unavailable" }, 200, { "cache-control": "public, max-age=60" });
  });

  app.get("/v1/anchors/usage/:file", async (c) => {
    const m = /^([0-9]{1,7})\.json$/.exec(c.req.param("file"));
    if (!m) throw notFound("anchor_not_found", "use /v1/anchors/usage/<unix day>.json");
    const row = await c.env.DB.prepare("SELECT leaves FROM anchors WHERE kind = 'usage' AND epoch = ? AND count > 0").bind(Number(m[1])).first<{ leaves: string }>();
    if (!row) throw notFound("anchor_not_found", "no usage anchored for that day");
    return c.body(row.leaves, 200, { "content-type": "application/json", "cache-control": "public, max-age=86400, immutable" });
  });

  app.post("/v1/admin/dev-vaults/run", async (c) => {
    await requireAdmin(c);
    const body = await readJson(c.req.raw, z.object({ now: z.unknown() }).partial());
    const deps = fundDeps(c.env, c.env.PUBLIC_API_URL ?? new URL(c.req.url).origin);
    return c.json({ data: await fundDevVaults({ ...deps, now: typeof body.now === "number" ? body.now : undefined }) });
  });
}
