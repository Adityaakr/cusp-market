/**
 * The verifier's side of the api (verifier/src/api/contract.ts; docs/spec.md section 6), and the provider-facing reads
 * built on it:
 *
 *   GET  /v1/verifier/feed?after=&limit=   requests to recount and score, oldest first (x-cusp-verifier)
 *   POST /v1/verifier/reports              { items: Report[] }, idempotent by item id (x-cusp-verifier)
 *   GET  /v1/verifier/providers/:provider  the provider on chain now, its organic traffic, a blockhash (x-cusp-verifier)
 *   POST /v1/verifier/status               { provider, tx }: relay a signed set_provider_status (x-cusp-verifier)
 *   GET  /v1/node/admission?provider=      latest admission report per model and manifest (public)
 *   GET  /v1/providers/:provider/activity  nodes, last 24 h, recent errors and earnings (public)
 *
 * The verifier signs its calls with a key listed in VERIFIER_KEYS:
 *   x-cusp-verifier: v1 signer=<base58> ts=<unix s> nonce=<hex 16 B> sig=<hex ed25519>
 * over "cusp.verifier.v1\n" + METHOD + "\n" + path with query + "\n" + ts + "\n" + nonce + "\n" + sha256hex(body).
 */
import type { Hono } from "hono";
import { sha256Hex, verifyDetached } from "@cusp/sdk/receipt-v1";
import { fees as feesOf, type Env } from "../env";
import { nodesOf, type EndpointRow } from "../directory/endpoints";
import { earningsOf, errorsOf, totalsOf } from "../live";
import { ApiError, badRequest, notFound } from "../errors";
import { readBody } from "../http";
import { decodeProvider, providerAddress, syncRegistry, type RegistryEnv } from "../chain/registry";
import { isPubkey } from "../auth/tokens";
import { TIERS } from "../routing/route";
import { fromBase64, JsonRpc } from "../payments/solana";
import { checkStatusTx } from "./status-tx";
import type { LedgerSnapshot } from "../payments/provider-ledger";

export const VERIFIER_AUTH_DOMAIN = "cusp.verifier.v1";
export const VERIFIER_AUTH_MAX_SKEW_SECS = 120;
const FEED_MAX = 200;
/** 500 reports, some with proofs. */
const REPORTS_MAX_BYTES = 8_000_000;
const enc = new TextEncoder();

export function verifierAuthMessage(method: string, pathWithQuery: string, ts: number, nonce: string, body: string): Uint8Array {
  return enc.encode([VERIFIER_AUTH_DOMAIN, method.toUpperCase(), pathWithQuery, String(ts), nonce, sha256Hex(enc.encode(body))].join("\n"));
}

export type VerifierAuth = { ok: true; signer: string; nonce: string } | { ok: false; reason: string };

/** Same check as the verifier's contract. Replay protection (the nonce table) is the caller's. */
export function checkVerifierAuth(header: string | null | undefined, method: string, pathWithQuery: string, body: string, allowed: string[], now = Math.floor(Date.now() / 1000)): VerifierAuth {
  if (!header) return { ok: false, reason: "missing x-cusp-verifier" };
  const parts = header.trim().split(/\s+/);
  if (parts[0] !== "v1") return { ok: false, reason: "unknown auth version" };
  const kv = new Map(parts.slice(1).map((p) => p.split("=", 2) as [string, string]));
  const signer = kv.get("signer") ?? "";
  const ts = Number(kv.get("ts"));
  const nonce = kv.get("nonce") ?? "";
  const sig = kv.get("sig") ?? "";
  if (!allowed.includes(signer)) return { ok: false, reason: "not a verifier key" };
  if (!Number.isInteger(ts) || Math.abs(now - ts) > VERIFIER_AUTH_MAX_SKEW_SECS) return { ok: false, reason: "stale or missing timestamp" };
  if (!/^[0-9a-f]{32}$/.test(nonce)) return { ok: false, reason: "bad nonce" };
  if (!/^[0-9a-f]{128}$/.test(sig) || !verifyDetached(signer, verifierAuthMessage(method, pathWithQuery, ts, nonce, body), sig)) return { ok: false, reason: "signature does not verify" };
  return { ok: true, signer, nonce };
}

const verifierKeys = (env: Env) => (env.VERIFIER_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

async function requireVerifier(env: Env, req: Request, body: string): Promise<string> {
  const u = new URL(req.url);
  const auth = checkVerifierAuth(req.headers.get("x-cusp-verifier"), req.method, u.pathname + u.search, body, verifierKeys(env));
  if (!auth.ok) throw new ApiError(401, "authentication_error", "verifier_auth", auth.reason);
  const used = await env.DB.prepare("INSERT OR IGNORE INTO verifier_nonces (nonce, at) VALUES (?, ?)").bind(`${auth.signer}:${auth.nonce}`, Date.now()).run();
  if (!used.meta.changes) throw new ApiError(401, "authentication_error", "verifier_auth", "nonce already used");
  return auth.signer;
}

/** What the gateway records per request for the feed, beside the receipt (written by the node's object). */
export interface FeedExtras {
  manifestRoot: string | null;
  offer: { priceIn: string; priceOut: string; priceCached: string; version: number; feeBps: number; devShareBps: number; royaltyBps: number };
  errorStatus: number | null;
  belowCapacity: boolean | null;
}

export function offerTerms(env: Env, offer: { priceIn: string; priceOut: string; priceCached: string; version: number }): FeedExtras["offer"] {
  const f = feesOf(env);
  return { priceIn: offer.priceIn, priceOut: offer.priceOut, priceCached: offer.priceCached, version: offer.version, feeBps: f.feeBps + f.devShareBps + f.royaltyBps, devShareBps: f.devShareBps, royaltyBps: f.royaltyBps };
}

const FEED_STATUS = new Set(["ok", "empty", "error", "timeout", "rate_limited", "receipt_fault"]);
const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== "string") return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/** Where a report is about: its provider, model and manifest (for the admission and activity reads). */
function reportSubject(item: Record<string, unknown>): { provider: string | null; model: string | null; manifestRoot: string | null } {
  const ep = item.endpoint as { provider?: string; model?: string; manifestRoot?: string } | undefined;
  const leaf = item.leaf as { provider?: string; manifestRoot?: string } | undefined;
  const s = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    provider: s(item.provider) ?? s(ep?.provider) ?? s(leaf?.provider),
    model: s(item.model) ?? s(ep?.model),
    manifestRoot: s(item.manifestRoot) ?? s(ep?.manifestRoot) ?? s(leaf?.manifestRoot),
  };
}

interface ProviderLedgerStub {
  snapshot(provider: string): Promise<LedgerSnapshot>;
  withhold(provider: string, requestId: string, amountMicro: string, reason: string): Promise<boolean>;
  clawback(provider: string, requestId: string, amountMicro: string, reason: string): Promise<{ clawedMicro: string; fromOwedMicro: string; debtMicro: string; replay: boolean }>;
}
interface AccountLedgerStub {
  addCredits(account: string, amountMicro: string): Promise<unknown>;
}
const providerLedger = (env: Env, provider: string) => env.PROVIDER_LEDGER.get(env.PROVIDER_LEDGER.idFromName(provider)) as unknown as ProviderLedgerStub;
const accountLedger = (env: Env, account: string) => env.LEDGER.get(env.LEDGER.idFromName(account)) as unknown as AccountLedgerStub;

/** A reported correction, at most what the request actually moved. */
export function creditable(reported: unknown, moved: string): string {
  if (typeof reported !== "string" || !/^[0-9]{1,12}$/.test(reported)) return "0";
  return BigInt(reported) < BigInt(moved) ? BigInt(reported).toString() : BigInt(moved).toString();
}

/**
 * An endpoint report sets the tier and, when it carries one, the score of the provider's rows for that manifest. House
 * endpoints attested by their upstream keep that tier. Returns the rows changed; a report older than one already applied
 * changes nothing.
 */
export async function applyEndpointReport(db: D1Database, it: Record<string, unknown>, sub: { provider: string | null; model: string | null; manifestRoot: string | null }): Promise<number> {
  if (!sub.provider || !sub.model || !sub.manifestRoot || !(TIERS as readonly unknown[]).includes(it.tier) || it.tier === "upstream-attested") return 0;
  const score = typeof it.scoreBps === "number" && Number.isInteger(it.scoreBps) && it.scoreBps >= 0 && it.scoreBps <= 10_000 ? it.scoreBps : null;
  const r = await db
    .prepare(
      `UPDATE endpoints SET tier = ?1, score_bps = COALESCE(?2, score_bps) WHERE provider = ?3 AND model = ?4 AND manifest_root = ?5 AND tier != 'upstream-attested'
          AND NOT EXISTS (SELECT 1 FROM verifier_reports WHERE kind = 'endpoint' AND provider = ?3 AND model = ?4 AND manifest_root = ?5 AND at > ?6)`,
    )
    .bind(it.tier as string, score, sub.provider, sub.model, sub.manifestRoot, it.at as number)
    .run();
  return r.meta.changes ? 1 : 0;
}

/** A buyer counts toward the end of probation from this much spent with the provider (verifier/src/score/window.ts DUST_MICRO). */
const BUYER_MIN_MICRO = 100_000;

/** Requests from buyers other than the verifier's own accounts and the provider, and how many buyers spent enough to count. */
export async function organicTraffic(db: D1Database, provider: string, verifierAccounts: string[]): Promise<{ organicRequests: number; distinctBuyers: number }> {
  const skip = [provider, ...verifierAccounts];
  const r = await db
    .prepare(
      `SELECT COALESCE(SUM(n), 0) AS requests, COALESCE(SUM(CASE WHEN spent >= ${BUYER_MIN_MICRO} THEN 1 ELSE 0 END), 0) AS buyers
         FROM (SELECT COUNT(*) AS n, SUM(CAST(billed_micro AS INTEGER)) AS spent FROM requests WHERE provider = ? AND account NOT IN (${skip.map(() => "?").join(", ")}) GROUP BY account)`,
    )
    .bind(provider, ...skip)
    .first<{ requests: number; buyers: number }>();
  return { organicRequests: r?.requests ?? 0, distinctBuyers: r?.buyers ?? 0 };
}

const DAY = 86_400_000;
const HOUR = 3_600_000;
const microSum = (v: unknown) => String(BigInt(Math.round(Number(v ?? 0))));

export function registerVerifierRoutes<E extends { Bindings: Env }>(app: Hono<E>): void {
  app.get("/v1/verifier/feed", async (c) => {
    await requireVerifier(c.env, c.req.raw, "");
    const after = c.req.query("after") ?? "0";
    if (!/^[0-9]{1,15}$/.test(after)) throw badRequest("invalid_cursor", "after must be a cursor from a previous page");
    const limit = Math.max(1, Math.min(FEED_MAX, Number(c.req.query("limit") ?? 100) || 100));
    const { results } = await c.env.DB.prepare(
      `SELECT r.rowid AS cur, r.id, r.account, r.provider, r.signer, r.model, r.status, r.billed_micro, r.receipt, r.countersig, r.created_at,
              r.manifest_root, r.offer, r.error_status, r.below_capacity, b.request, b.response
         FROM requests r JOIN request_bodies b ON b.id = r.id
        WHERE r.rowid > ? ORDER BY r.rowid LIMIT ?`,
    )
      .bind(Number(after), limit)
      .all<Record<string, unknown>>();
    const records = results.map((r) => ({
      cursor: String(r.cur),
      requestId: r.id as string,
      ts: r.created_at as number,
      buyer: sha256Hex(enc.encode(r.account as string)),
      provider: (r.provider as string) ?? "",
      signer: (r.signer as string) ?? "",
      model: r.model as string,
      manifestRoot: (r.manifest_root as string) ?? "",
      status: FEED_STATUS.has(r.status as string) ? r.status : "error",
      errorStatus: (r.error_status as number | null) ?? null,
      belowCapacity: r.below_capacity === null || r.below_capacity === undefined ? null : r.below_capacity === 1,
      billedMicro: (r.billed_micro as string) ?? "0",
      offer: json(r.offer, null),
      request: json(r.request, null),
      response: json(r.response, null),
      receipt: json(r.receipt, null),
      countersignature: json(r.countersig, null),
    }));
    return c.json({ records, next: records.length ? records[records.length - 1]!.cursor : after });
  });

  app.post("/v1/verifier/reports", async (c) => {
    const raw = await readBody(c.req.raw, REPORTS_MAX_BYTES);
    await requireVerifier(c.env, c.req.raw, raw);
    const body = json<{ items?: unknown }>(raw, {});
    if (!Array.isArray(body.items) || body.items.length > 500) throw badRequest("invalid", "items (an array of at most 500 reports) required");
    let accepted = 0;
    let applied = 0;
    const now = Date.now();
    for (const it of body.items as Record<string, unknown>[]) {
      if (!it || typeof it.id !== "string" || typeof it.kind !== "string" || typeof it.at !== "number" || it.id.length > 200) continue;
      const sub = reportSubject(it);
      const ins = await c.env.DB.prepare("INSERT OR IGNORE INTO verifier_reports (id, kind, at, provider, model, manifest_root, body, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(it.id, it.kind, it.at, sub.provider, sub.model, sub.manifestRoot, JSON.stringify(it), now)
        .run();
      if (!ins.meta.changes) continue;
      accepted++;
      if (it.kind === "endpoint") applied += await applyEndpointReport(c.env.DB, it, sub);
      // A recount that disallowed usage: give the buyer the difference back and hold it from the provider's next voucher.
      if (it.kind === "credit" && typeof it.requestId === "string") {
        const req = await c.env.DB.prepare("SELECT account, provider, billed_micro, provider_micro FROM requests WHERE id = ?").bind(it.requestId).first<{ account: string; provider: string | null; billed_micro: string; provider_micro: string }>();
        // One correction per request, whatever the report ids say, and never more than the request moved: a verifier key
        // must not be able to mint credits.
        const once = req ? await c.env.DB.prepare("INSERT OR IGNORE INTO verifier_reports (id, kind, at, provider, model, manifest_root, body, received_at) VALUES (?, 'credit-applied', ?, ?, NULL, NULL, '{}', ?)").bind(`credit-applied:${it.requestId}`, it.at, req.provider, now).run() : null;
        if (req && once?.meta.changes) {
          const buyerMicro = creditable(it.buyerMicro, req.billed_micro);
          const providerMicro = creditable(it.providerMicro, req.provider_micro);
          if (buyerMicro !== "0") await accountLedger(c.env, req.account).addCredits(req.account, buyerMicro);
          // The provider gives back its share of the overcount: from what no voucher covers yet, else from its next credits.
          if (req.provider && providerMicro !== "0") await providerLedger(c.env, req.provider).clawback(req.provider, it.requestId, providerMicro, String(it.reason ?? "usage_over_report"));
          applied++;
        }
      }
    }
    return c.json({ accepted, applied });
  });

  const chain = (env: Env) => {
    const e = env as Env & RegistryEnv;
    if (!e.SOLANA_RPC_URL) throw new ApiError(503, "server_error", "chain_unavailable", "this gateway cannot read the chain right now");
    return { env: e, rpc: new JsonRpc(e.SOLANA_RPC_URL, { retries: 2 }) };
  };

  app.get("/v1/verifier/providers/:provider", async (c) => {
    await requireVerifier(c.env, c.req.raw, "");
    const provider = c.req.param("provider");
    if (!isPubkey(provider)) throw badRequest("invalid_provider", "provider must be a wallet address");
    const { env, rpc } = chain(c.env);
    const [account, { blockhash }, traffic] = await Promise.all([
      rpc.getAccountInfo(providerAddress(provider, env.CUSP_PROGRAM_ID)),
      rpc.getLatestBlockhash(),
      organicTraffic(env.DB, provider, (env.VERIFIER_ACCOUNTS ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
    ]);
    if (!account) throw notFound("provider_not_found", "no such provider on chain");
    const p = decodeProvider(account.data);
    return c.json({ provider, status: p.status, statusAt: p.statusAt, ...traffic, blockhash }, 200, { "cache-control": "no-store" });
  });

  // The verifier signs, the gateway only relays: it holds the RPC endpoint, and refuses anything but one
  // set_provider_status to Probation or Active, so this route can never suspend a provider or move money.
  app.post("/v1/verifier/status", async (c) => {
    const raw = await readBody(c.req.raw, 10_000);
    await requireVerifier(c.env, c.req.raw, raw);
    const body = json<{ provider?: unknown; tx?: unknown }>(raw, {});
    if (typeof body.provider !== "string" || !isPubkey(body.provider) || typeof body.tx !== "string") throw badRequest("invalid", "provider and tx (base64) required");
    const { env, rpc } = chain(c.env);
    let wire: Uint8Array;
    let status: string;
    try {
      wire = fromBase64(body.tx);
      status = checkStatusTx(wire, body.provider, env.CUSP_PROGRAM_ID);
    } catch (e) {
      throw badRequest("invalid_transaction", (e as Error).message);
    }
    const signature = await rpc.sendTransaction(wire);
    await rpc.confirm(signature, 30_000);
    // Read it back now, so the dashboard does not wait for the next cron.
    await syncRegistry(env, body.provider, rpc).catch((e: unknown) => console.log(`status ${body.provider as string}: ${String(e)}`));
    return c.json({ signature, status });
  });

  app.get("/v1/node/admission", async (c) => {
    const provider = c.req.query("provider") ?? "";
    if (!provider) throw badRequest("invalid", "provider is required");
    const { results } = await c.env.DB.prepare(
      `SELECT body FROM verifier_reports v
        WHERE kind = 'admission' AND provider = ?
          AND at = (SELECT MAX(at) FROM verifier_reports w WHERE w.kind = 'admission' AND w.provider = v.provider AND w.model IS v.model AND w.manifest_root IS v.manifest_root
                       AND json_extract(w.body, '$.signer') IS json_extract(v.body, '$.signer'))
        ORDER BY model`,
    )
      .bind(provider)
      .all<{ body: string }>();
    return c.json({ provider, reports: results.map((r) => json(r.body, null)).filter(Boolean) });
  });

  app.get("/v1/providers/:provider/activity", async (c) => {
    const provider = c.req.param("provider");
    const db = c.env.DB;
    const now = Date.now();
    const [eps, { hours, days: before }] = await Promise.all([
      db.prepare("SELECT signer, model, status, connected, last_seen, engine, gpu_class, inflight, capacity, phase, routable, reason FROM endpoints WHERE provider = ? ORDER BY signer, model").bind(provider).all<EndpointRow>(),
      totalsOf(db, provider, now),
    ]);
    if (!eps.results.length && !hours.length) throw notFound("provider_not_found", "no such provider");
    const errors = await errorsOf(db, provider, hours, now);
    const midnight = Math.floor(now / DAY) * DAY;
    const today = hours.filter((h) => h.hour >= midnight).reduce((t, h) => ({ ...t, requests: t.requests + h.requests, earned: t.earned + h.earned }), { day: new Date(midnight).toISOString().slice(0, 10), requests: 0, earned: 0 });
    const days = [...before, ...(today.requests ? [today] : [])];

    const byHour = new Map(hours.map((h) => [h.hour, h]));
    const first = Math.floor((now - DAY) / HOUR) * HOUR + HOUR;
    const hourRows = Array.from({ length: 24 }, (_, i) => {
      const t = first + i * HOUR;
      const h = byHour.get(t);
      return { hour: t, requests: h?.requests ?? 0, ok: h?.ok ?? 0, errors: h ? h.requests - h.ok : 0, earned_micro: microSum(h?.earned) };
    });

    let snap: LedgerSnapshot | null = null;
    try {
      snap = await providerLedger(c.env, provider).snapshot(provider);
    } catch {
      snap = null;
    }
    const ch = snap?.channel;
    return c.json({
      provider,
      nodes: nodesOf(eps.results, now),
      hours: hourRows,
      errors: errors.map((e) => {
        const msg = (e.error as string) ?? "";
        return { at: e.created_at as number, node: (e.signer as string) ?? "", model: e.model as string, code: FEED_STATUS.has(e.status as string) ? (e.status as string) : "error", message: msg.slice(0, 300), request_id: (e.id as string) ?? null };
      }),
      earnings: {
        today_micro: microSum(today.earned),
        week_micro: microSum(days.reduce((n, d) => n + d.earned, 0)),
        unsettled_micro: earningsOf(snap).unsettled_micro,
        // Held back from the provider: failed checks (withheld) and verifier recounts of credited requests (clawed back).
        withheld_micro: (BigInt(snap?.withheldMicro ?? "0") + BigInt(snap?.clawedBackMicro ?? "0")).toString(),
        days: days.map((d) => ({ day: d.day, requests: d.requests, earned_micro: microSum(d.earned) })),
        vouchers: snap?.last ? [{ channel: snap.last.channel, cumulativeMicro: snap.last.cumulative, settledMicro: ch?.settledMicro ?? "0", issued_at: null }] : [],
      },
    });
  });
}
