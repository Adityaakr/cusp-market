/**
 * `cusp.json`: how a model developer claims a model's royalty route, by committing this file to the model's own repo.
 *
 *   { "schema": "cusp.claim/1", "payout": "<Solana address>", "royalty_bps": 250 }
 *
 * Parsing and validation only. Which claim wins (earliest commit containing the shards, after a challenge window),
 * whether a developer-set royalty exists at all and its ceiling, and how restricted payees are handled are the open
 * K12 decision, so the ceiling is a parameter and nothing here decides a route.
 */
import { PublicKey } from "@cusp/sdk";

export interface Claim {
  schema: "cusp.claim/1";
  payout: string;
  royaltyBps: number;
  contact: string | null;
}

export function parseClaim(text: string, opts: { maxRoyaltyBps: number }): { ok: true; claim: Claim } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "cusp.json is not valid JSON" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "cusp.json must be a JSON object" };
  const o = raw as Record<string, unknown>;
  if (o.schema !== "cusp.claim/1") return { ok: false, error: `unknown schema ${JSON.stringify(o.schema)}; expected "cusp.claim/1"` };
  if (typeof o.payout !== "string") return { ok: false, error: "payout must be a Solana address string" };
  let payout: PublicKey;
  try {
    payout = new PublicKey(o.payout);
  } catch {
    return { ok: false, error: "payout is not a valid Solana address" };
  }
  if (payout.toBase58() !== o.payout) return { ok: false, error: "payout is not in canonical base58" };
  const bps = o.royalty_bps ?? 0;
  if (typeof bps !== "number" || !Number.isInteger(bps) || bps < 0) return { ok: false, error: "royalty_bps must be a non-negative integer" };
  if (bps > opts.maxRoyaltyBps) return { ok: false, error: `royalty_bps ${bps} is above the ${opts.maxRoyaltyBps} ceiling` };
  const contact = o.contact === undefined ? null : typeof o.contact === "string" ? o.contact : undefined;
  if (contact === undefined) return { ok: false, error: "contact must be a string" };
  const extra = Object.keys(o).filter((k) => !["schema", "payout", "royalty_bps", "contact"].includes(k));
  if (extra.length) return { ok: false, error: `unknown fields: ${extra.join(", ")}` };
  return { ok: true, claim: { schema: "cusp.claim/1", payout: o.payout, royaltyBps: bps, contact } };
}
