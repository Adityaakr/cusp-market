/**
 * How the verifier's results and the probation cap steer routing (docs/spec.md sections 6 and 9). Read from what the
 * verifier reported (`verifier_reports`), what the chain says (`chain_providers`) and today's routed spend, never from
 * columns a node's hello rewrites, so a reconnect cannot clear a result:
 *
 *   not routed      the latest endpoint report raises a failing flag (canary band, usage inflation, Token-DiFR band),
 *                   or a provider on probation has been routed 20 × its stake today. The figure here is read from the
 *                   request log, a few seconds late; probation-cap.ts stops a request that would pass the cap
 *   a quarter       the latest endpoint report is suspect, or this node's latest admission failed
 *   full weight     everything else
 *
 * The router multiplies an endpoint's weight by its score as before. Requests from the verifier's own accounts are
 * never held back (its canaries must still reach a provider to see it recover) and take nothing from the cap.
 */
import { RefreshingCache, type Later } from "../cache";
import { nearest, type Reads } from "../db";
import type { EndpointRow } from "../directory/endpoints";
import type { Endpoint } from "../routing/route";

/** Flags whose endpoint takes no traffic until a later report clears them. */
export const FAIL_FLAGS: Record<string, string> = {
  canary_band: "its answers to test prompts fell outside the reference band",
  usage_inflation: "it billed more tokens than its answers hold",
  difr_band: "re-scored answers do not match the model's weights",
};
/** Flags that cut an endpoint's share while the verifier checks it more often. */
export const SUSPECT_FLAGS: Record<string, string> = {
  canary_suspect: "some answers to test prompts fell outside the reference band",
  difr_suspect: "some re-scored answers were far from the model's weights",
};
/** Weight of a suspect endpoint, or of a node whose latest admission failed. */
export const REDUCED_WEIGHT = 0.25;
/** On probation, routed spend is capped at this multiple of stake per UTC day (spec section 9). */
export const PROBATION_CAP_MULTIPLE = 20n;

export interface EndpointReportBody {
  at: number;
  tier?: string;
  flags?: string[];
  fixes?: Record<string, string>;
  scoreBps?: number | null;
  coverage?: Record<string, unknown>;
}
export interface AdmissionReportBody {
  at: number;
  passed: boolean;
  checks?: { name: string; ok: boolean }[];
}

/** What steers one endpoint: its routing weight, why it is not routed (held), and why it is routed less (reason). */
export interface Standing {
  weight: number;
  /** Set when the endpoint takes no traffic; the short form goes in a 503's reasons. */
  held: { code: "failed_verification" | "probation_cap"; message: string } | null;
  /** Why the weight is cut, or why it is held. */
  reason: string | null;
  verifier: {
    tier: string | null;
    flags: string[];
    checked_at: number | null;
    admission: { passed: boolean; at: number; failed: string[] } | null;
  } | null;
  probation_cap: { cap_micro: string; spent_today_micro: string } | null;
}

export interface StandingInputs {
  endpoint: EndpointReportBody | null;
  admission: AdmissionReportBody | null;
  /** The provider on chain, if the sync has seen it. */
  chain: { status: string; stakeMicro: string | null } | null;
  spentTodayMicro: bigint;
}

export const usdc = (micro: bigint) => {
  const s = micro.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, "") || "0";
};

export function standingOf(i: StandingInputs): Standing {
  const flags = i.endpoint?.flags ?? [];
  const failedChecks = i.admission && !i.admission.passed ? (i.admission.checks ?? []).filter((c) => !c.ok).map((c) => c.name) : [];
  const verifier = i.endpoint || i.admission
    ? { tier: i.endpoint?.tier ?? null, flags, checked_at: i.endpoint?.at ?? null, admission: i.admission ? { passed: i.admission.passed, at: i.admission.at, failed: failedChecks } : null }
    : null;

  let probation_cap: Standing["probation_cap"] = null;
  if (i.chain && (i.chain.status === "registered" || i.chain.status === "probation")) {
    const cap = PROBATION_CAP_MULTIPLE * BigInt(i.chain.stakeMicro && /^[0-9]+$/.test(i.chain.stakeMicro) ? i.chain.stakeMicro : "0");
    probation_cap = { cap_micro: cap.toString(), spent_today_micro: i.spentTodayMicro.toString() };
    if (i.spentTodayMicro >= cap) {
      const message = cap === 0n ? "on probation with no stake on chain, so no spend can be routed to it" : `on probation and routed ${usdc(i.spentTodayMicro)} of its ${usdc(cap)} USDC cap today (20 × stake); routing resumes at 00:00 UTC`;
      return { weight: 0, held: { code: "probation_cap", message }, reason: message, verifier, probation_cap };
    }
  }

  const failing = flags.filter((f) => FAIL_FLAGS[f]);
  if (failing.length) {
    const fix = failing.map((f) => i.endpoint?.fixes?.[f]).find(Boolean);
    const message = `not routed: the verifier found ${failing.map((f) => FAIL_FLAGS[f]).join(", and ")}${fix ? `. ${fix}` : ""}`;
    return { weight: 0, held: { code: "failed_verification", message }, reason: message, verifier, probation_cap };
  }
  const suspect = flags.filter((f) => SUSPECT_FLAGS[f]);
  if (suspect.length) return { weight: REDUCED_WEIGHT, held: null, reason: `routed less while checked more often: ${suspect.map((f) => SUSPECT_FLAGS[f]).join(", and ")}`, verifier, probation_cap };
  if (failedChecks.length) return { weight: REDUCED_WEIGHT, held: null, reason: `routed less: its latest admission failed (${failedChecks.join(", ")}); the verifier checks it again on its own`, verifier, probation_cap };
  return { weight: 1, held: null, reason: null, verifier, probation_cap };
}

const parse = <T>(s: string): T | null => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

const DAY = 86_400_000;
const cache = new RefreshingCache<Standings>({ ttlMs: 15_000, refreshMs: 7_500 });

export interface Standings {
  of(r: Pick<EndpointRow, "provider" | "signer" | "model" | "manifest_root">): Standing;
}

/** Every endpoint's standing, at most 15 s old. */
export const loadStandings = (db: D1Database, verifierAccounts: string[], later?: Later): Promise<Standings> => cache.get("all", () => readStandings(nearest(db), verifierAccounts), later);

/** Every endpoint's standing from the database: four reads in one round trip. */
export async function readStandings(db: Reads, verifierAccounts: string[], now = Date.now()): Promise<Standings> {
  const midnight = Math.floor(now / DAY) * DAY;
  const [eps, adm, chain, spend] = (await db.batch([
    db
      .prepare(
        `SELECT provider, model, manifest_root, body FROM verifier_reports v
          WHERE kind = 'endpoint' AND at = (SELECT MAX(at) FROM verifier_reports w WHERE w.kind = 'endpoint' AND w.provider = v.provider AND w.model IS v.model AND w.manifest_root IS v.manifest_root)`,
      ),
    db
      .prepare(
        `SELECT provider, model, manifest_root, json_extract(body, '$.signer') AS signer, body FROM verifier_reports v
          WHERE kind = 'admission' AND at = (SELECT MAX(at) FROM verifier_reports w WHERE w.kind = 'admission' AND w.provider = v.provider AND w.model IS v.model AND w.manifest_root IS v.manifest_root
                                                AND json_extract(w.body, '$.signer') IS json_extract(v.body, '$.signer'))`,
      ),
    db.prepare("SELECT provider, status, stake_micro FROM chain_providers"),
    db
      .prepare(
        `SELECT provider, COALESCE(SUM(CAST(billed_micro AS INTEGER)), 0) AS spent FROM requests
          WHERE created_at >= ? AND provider IN (SELECT provider FROM chain_providers WHERE status IN ('registered', 'probation'))
            AND account NOT IN (SELECT value FROM json_each(?)) GROUP BY provider`,
      )
      .bind(midnight, JSON.stringify(verifierAccounts)),
  ])) as unknown as [
    { results: { provider: string; model: string; manifest_root: string; body: string }[] },
    { results: { provider: string; model: string; manifest_root: string; signer: string | null; body: string }[] },
    { results: { provider: string; status: string; stake_micro: string | null }[] },
    { results: { provider: string; spent: number }[] },
  ];
  const endpoint = new Map(eps.results.map((r) => [`${r.provider}|${r.model}|${r.manifest_root}`, parse<EndpointReportBody>(r.body)]));
  const admission = new Map(adm.results.map((r) => [`${r.provider}|${r.signer}|${r.model}|${r.manifest_root}`, parse<AdmissionReportBody>(r.body)]));
  const chainOf = new Map(chain.results.map((r) => [r.provider, { status: r.status, stakeMicro: r.stake_micro }]));
  const spent = new Map(spend.results.map((r) => [r.provider, BigInt(Math.round(Number(r.spent)))]));
  return {
    of: (r) =>
      standingOf({
        endpoint: endpoint.get(`${r.provider}|${r.model}|${r.manifest_root}`) ?? null,
        admission: admission.get(`${r.provider}|${r.signer}|${r.model}|${r.manifest_root}`) ?? null,
        chain: chainOf.get(r.provider) ?? null,
        spentTodayMicro: spent.get(r.provider) ?? 0n,
      }),
  };
}

/**
 * Endpoints with their weight, their probation cap, and held ones marked (the router drops them with the reason). The
 * verifier's own canaries pass `verifierBuyer` and are held back by nothing.
 */
export function withStanding(rows: EndpointRow[], toEndpoint: (r: EndpointRow) => Endpoint, s: Standings, verifierBuyer = false): Endpoint[] {
  return rows.map((r) => {
    const st = s.of(r);
    const e = toEndpoint(r);
    if (verifierBuyer) return e;
    return { ...e, weight: st.weight, ...(st.probation_cap ? { probationCapMicro: st.probation_cap.cap_micro } : {}), ...(st.held ? { held: st.held.code === "probation_cap" ? "probation cap" : "failed verification" } : {}) };
  });
}
