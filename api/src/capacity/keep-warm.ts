/**
 * Keep-warm requests. A `warm` frame keeps a model loaded, but it does not run it, and an idle machine still pages the
 * weights out or clocks its GPU down: measured on an Apple M3 with Ollama, a short prompt's first token takes 0.3 to
 * 0.5 s in steady use, over 1 s after 15 idle minutes and 4 to 7 s after an hour. So the cron sends each warm-pool node
 * that has been idle for KEEP_WARM_IDLE_MS a real request of a few tokens.
 *
 * It is an ordinary request to the node: receipt checked, provider paid (about 2 micro-USDC, by CUSP). It is nobody's
 * traffic: marked `warm`, it is left out of every public figure, of the endpoint's own medians, of the capacity plan,
 * and of what counts toward probation, referrals and developer shares (WARM_ACCOUNT, src/referrals/rules.ts).
 */
import { findModel } from "../catalog/models";
import { prepareChat } from "../chat/prepare";
import { toEndpoint, type EndpointRow } from "../directory/endpoints";
import { fees, type Env } from "../env";
import { ulid } from "../ids";
import type { ServeInput } from "../node/connection";
import { worstCase } from "../pricing";
import { WARM_ACCOUNT } from "../referrals/rules";

/** Idle this long, a node gets a keep-warm request. The cron runs every 5 minutes, so at most about 10 minutes pass. */
export const KEEP_WARM_IDLE_MS = 9 * 60_000;
/** Most nodes warmed per run: the cron shares one invocation's subrequests with its other jobs. */
export const MAX_KEEP_WARM = 5;
/** Enough for a first token from a model that thinks first, too few to matter to the node. */
export const KEEP_WARM_TOKENS = 8;
const DEADLINE_MS = 45_000;

/** Whether a node can go cold and is free to be warmed: the Workers AI node cannot, and a busy one is warm already. */
export function goesCold(r: Pick<EndpointRow, "engine" | "inflight" | "phase">): boolean {
  return r.engine !== "workers-ai" && r.inflight === 0 && r.phase !== "loading" && r.phase !== "draining";
}

export function keepWarmInput(r: EndpointRow, f: ReturnType<typeof fees>, now = Date.now()): ServeInput | null {
  const model = findModel(r.model);
  const e = toEndpoint(r);
  if (!model || r.price_in === null || r.price_out === null) return null;
  const prep = prepareChat({ model: model.id, messages: [{ role: "user", content: "Hi" }], max_tokens: KEEP_WARM_TOKENS, temperature: 0 }, model, 1);
  return {
    requestId: ulid(now),
    account: WARM_ACCOUNT,
    keyHash: null,
    model: model.id,
    hashed: prep.hashed,
    forward: prep.forward as unknown as Record<string, unknown>,
    clientStream: false,
    offer: { priceIn: e.price.priceIn.toString(), priceOut: e.price.priceOut.toString(), priceCached: e.price.priceCached.toString(), version: e.offerVersion },
    billing: "external",
    ceilingMicro: worstCase(prep.promptEstimate, KEEP_WARM_TOKENS, e.price, f).toString(),
    traffic: "warm",
    created: Math.floor(now / 1000),
    deadlineMs: DEADLINE_MS,
    acceptedAt: now,
  };
}

/** Warm the pool's idle nodes (`pool`: signer and model, from the capacity plan). Returns how many were sent a request. */
export async function keepWarm(env: Env, pool: { signer: string; model: string }[], now = Date.now()): Promise<number> {
  if (!pool.length) return 0;
  const signers = JSON.stringify([...new Set(pool.map((p) => p.signer))]);
  const [rows, served] = await env.DB.batch<unknown>([
    env.DB.prepare("SELECT * FROM endpoints WHERE signer IN (SELECT value FROM json_each(?))").bind(signers),
    env.DB.prepare("SELECT DISTINCT signer, model FROM requests WHERE created_at > ? AND status = 'ok' AND signer IN (SELECT value FROM json_each(?))").bind(now - KEEP_WARM_IDLE_MS, signers),
  ]);
  const recent = new Set((served!.results as { signer: string; model: string }[]).map((r) => `${r.signer}|${r.model}`));
  const due = (rows!.results as EndpointRow[]).filter((r) => pool.some((p) => p.signer === r.signer && p.model === r.model) && goesCold(r) && !recent.has(`${r.signer}|${r.model}`));
  const f = fees(env);
  const inputs = due.slice(0, MAX_KEEP_WARM).flatMap((r) => {
    const input = keepWarmInput(r, f, now);
    return input ? [{ input, signer: r.signer }] : [];
  });
  await Promise.allSettled(
    inputs.map(async ({ input, signer }) => {
      const res = await env.PROVIDERS.get(env.PROVIDERS.idFromName(signer)).fetch(`https://provider/serve?signer=${signer}`, { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
      await res.body?.cancel();
    }),
  );
  return inputs.length;
}
