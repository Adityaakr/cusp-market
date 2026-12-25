/**
 * The verifier's side of `api/` (docs/spec.md section 6, "Verifier and api").
 *
 * The verifier buys canaries like any buyer: ordinary API keys on ordinary accounts, `POST /v1/chat/completions`.
 * Everything else uses its own key, sent as
 *
 *   x-cusp-verifier: v1 signer=<base58> ts=<unix s> nonce=<hex 16 B> sig=<hex ed25519>
 *
 * signed over "cusp.verifier.v1\n" + METHOD + "\n" + path (with query) + "\n" + ts + "\n" + nonce + "\n" +
 * sha256hex(body). The api accepts only keys listed in its VERIFIER_KEYS and a clock skew of at most 120 s.
 *
 *   GET  /v1/verifier/feed?after=<cursor>&limit=<n>   requests to recount and score (FeedRecord), oldest first
 *   POST /v1/verifier/reports                          { items: Report[] }, idempotent by item id
 */
import { randomNonceHex, sha256Hex, signDetached, verifyDetached, publicKeyOf, type Countersignature, type Ed25519Seed, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

export const VERIFIER_AUTH_DOMAIN = "cusp.verifier.v1";
export const VERIFIER_AUTH_HEADER = "x-cusp-verifier";
export const VERIFIER_AUTH_MAX_SKEW_SECS = 120;

const enc = (s: string) => new TextEncoder().encode(s);

export function verifierAuthMessage(method: string, pathWithQuery: string, ts: number, nonce: string, body: string): Uint8Array {
  return enc([VERIFIER_AUTH_DOMAIN, method.toUpperCase(), pathWithQuery, String(ts), nonce, sha256Hex(body)].join("\n"));
}

export function signVerifierRequest(key: Ed25519Seed, method: string, pathWithQuery: string, body: string, now = Math.floor(Date.now() / 1000), nonce = randomNonceHex()): string {
  return `v1 signer=${publicKeyOf(key)} ts=${now} nonce=${nonce} sig=${signDetached(key, verifierAuthMessage(method, pathWithQuery, now, nonce, body))}`;
}

export type VerifierAuthResult = { ok: true; signer: string; nonce: string } | { ok: false; reason: string };

/** The api's check (also used by the test api). Replay protection (the nonce cache) is the caller's. */
export function verifyVerifierRequest(header: string | null | undefined, method: string, pathWithQuery: string, body: string, allowed: string[], now = Math.floor(Date.now() / 1000)): VerifierAuthResult {
  if (!header) return { ok: false, reason: `missing ${VERIFIER_AUTH_HEADER}` };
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
  if (!verifyDetached(signer, verifierAuthMessage(method, pathWithQuery, ts, nonce, body), sig)) return { ok: false, reason: "signature does not verify" };
  return { ok: true, signer, nonce };
}

/** Request outcome as the api recorded it. */
export type FeedStatus = "ok" | "empty" | "error" | "timeout" | "rate_limited" | "receipt_fault";

export interface OfferTerms {
  /** Micro-USDC per 1M tokens, decimal strings. */
  priceIn: string;
  priceOut: string;
  priceCached: string;
  version: number;
  /** Basis points added to the provider price for the buyer: fee_bps + dev_share_bps + royalty_bps. */
  feeBps: number;
  devShareBps: number;
  royaltyBps: number;
}

/** One request, as `GET /v1/verifier/feed` returns it. */
export interface FeedRecord {
  /** Opaque, increasing; pass the last one back as `after`. */
  cursor: string;
  requestId: string;
  /** Unix ms when the gateway received the request. */
  ts: number;
  /** Paying account, hashed by the api (sha256 hex of the account id): enough to cap and count buyers. */
  buyer: string;
  provider: string;
  signer: string;
  model: string;
  manifestRoot: string;
  status: FeedStatus;
  /** HTTP-like status of a failure, and whether the node was below its declared capacity when it failed. */
  errorStatus: number | null;
  belowCapacity: boolean | null;
  billedMicro: string;
  offer: OfferTerms;
  /** The forwarded body fields that the receipt's requestHash covers (spec section 4). */
  request: { messages: unknown[]; tools: unknown[] | null; tool_choice: unknown; response_format: unknown; max_tokens: number | null; temperature: number | null; top_p: number | null; top_k: number | null; seed: number | null; stop: unknown };
  /** The assembled assistant message the buyer received; null on failure. */
  response: { content: string | null; reasoning: string | null; tool_calls: unknown[] | null; finish_reason: string | null } | null;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
}

export interface FeedPage {
  records: FeedRecord[];
  /** Cursor of the last record, or the `after` that was passed when there was nothing new. */
  next: string;
}

/** Endpoint = one provider's model manifest. */
export interface EndpointRef {
  provider: string;
  model: string;
  manifestRoot: string;
}

export type Tier = "signed" | "metered" | "audited" | "re-executed" | "upstream-attested";

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
  /** What the operator should do about a failure (verifier/src/operator.ts). */
  fix?: string;
}

/**
 * The score an endpoint's window gives today (spec section 9), and whether it went to the directory: only once it rests
 * on SCORE_MIN_CANARIES canaries and SCORE_MIN_ORGANIC organic requests (weighted, after the dust filter), because
 * before that the formula's prior holds every provider near zero.
 */
export interface ScoreCoverage {
  bps: number;
  posted: boolean;
  gate: "ok" | "probation" | "fault";
  canaries: number;
  organic: number;
}

export type Report =
  | {
      kind: "admission";
      /** Stable id, so a retried post is a no-op. */
      id: string;
      at: number;
      provider: string;
      signer: string | null;
      model: string;
      manifestRoot: string;
      passed: boolean;
      checks: Check[];
    }
  | {
      kind: "credit";
      id: string;
      at: number;
      requestId: string;
      buyer: string;
      provider: string;
      /** Micro-USDC to give back to the buyer and to hold back from the provider's next leg-2 voucher. */
      buyerMicro: string;
      providerMicro: string;
      reason: "usage_over_report";
      /** Tokens billed beyond the recount, per meter. */
      disallowed: { prompt: number; completion: number };
    }
  | {
      kind: "endpoint";
      id: string;
      at: number;
      endpoint: EndpointRef;
      tier: Tier;
      /** What each tier rests on, for the "does not prove" page. */
      coverage: { recounted: number; recountable: number; canaries7d: number; canaryPassShare: number | null; auditRate: number; rescored7d?: number; difrZ?: number | null; score?: ScoreCoverage };
      flags: string[];
      /** The operator's next step for each flag. */
      fixes?: Record<string, string>;
      scoreBps: number | null;
    }
  | {
      kind: "incident";
      id: string;
      at: number;
      endpoint: EndpointRef;
      severity: "statistical" | "deterministic";
      code: "canary_band" | "usage_inflation" | "receipt_fault" | "manifest_mismatch" | "admission_failed" | "difr_band";
      summary: string;
      evidence: Record<string, unknown>;
    }
  | {
      /** One leaf of the day's score tree, with its proof: the leaderboard and the 8004 mirror's URI serve these. */
      kind: "score";
      id: string;
      at: number;
      epoch: number;
      root: string;
      leaf: { provider: string; manifestRoot: string; epoch: number; scoreBps: number; rBps: number; vBps: number; lBps: number; tBps: number; n: number };
      /** Hex of the encoded leaf; hash = sha256(0x00 ‖ bytes). */
      bytes: string;
      hash: string;
      proof: string[];
      gate: "ok" | "probation" | "fault";
    }
  | {
      /** The day's usage root: each model's developer share of independent-buyer spend, for fund_dev_vaults. */
      kind: "usage";
      id: string;
      at: number;
      epoch: number;
      root: string;
      totalMicro: string;
      entries: { manifestRoot: string; amountMicro: string; requests: number; bytes: string; hash: string; proof: string[] }[];
    }
  | {
      /** The Token-DiFR sample: the commitment before the day, the secret after it (difr/sample.ts). */
      kind: "sample";
      id: string;
      at: number;
      epoch: number;
      commitment: string;
      secret: string | null;
    }
  | {
      kind: "audit";
      id: string;
      at: number;
      requestId: string;
      endpoint: EndpointRef;
      method: "canary" | "recount" | "token-difr";
      ok: boolean;
      detail: Record<string, unknown>;
    };
