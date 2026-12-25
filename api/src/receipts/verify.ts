/**
 * Check any CUSP answer, for anyone (public, no key):
 *
 *   GET  /v1/receipts/verify?id=<request id>
 *   POST /v1/receipts/verify   { request_id } or { receipt, response?, request? }
 *
 * The checks are the SDK's own `verify` (sdk/src/receipt-verify.ts), so this answer is the one a buyer gets offline.
 * What the gateway adds is what a pasted receipt cannot carry:
 *   - the provider's registered receipt keys (chain_providers, synced from Solana; house providers from config);
 *   - the hour's anchor proof, and the root read back from the anchor account on Solana;
 *   - the gateway's signed timing statement and countersignature, when only a receipt was pasted;
 *   - for a request id, the request and answer the gateway keeps for 7 days (for the verifier), hashed here: only
 *     pass or fail comes back, never their text;
 *   - for a pasted receipt, whether it is the receipt CUSP recorded under its request id.
 * The answer carries the evidence it checked (`evidence`), so a browser can run `verify` on it again itself.
 */
import type { Hono } from "hono";
import { publicKeyOf, receiptV1Hash, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";
import { evidenceOf, verify, type AnswerCheck, type AnswerEvidence, type VerifyOptions } from "@cusp/sdk/receipt-verify";
import type { BuyerRequest } from "@cusp/sdk/response";

import { anchorFor, anchorPda, anchoredRoot, KIND_RECEIPTS, CUSP_V2_PROGRAM } from "../anchor/receipts";
import { chainProvider } from "../chain/registry";
import { hexSeed, houseProviders, type Env } from "../env";
import { badRequest, notFound } from "../errors";
import { readBody } from "../http";
import { JsonRpc } from "../payments/solana";

/** A pasted completion with its receipt fits easily; a whole long chat does not need to be pasted to check a receipt. */
export const VERIFY_BODY_BYTES = 512 * 1024;

const REQUEST_ID = /^[0-9A-Za-z_-]{6,64}$/;

interface RequestRow {
  id: string;
  provider: string | null;
  model: string;
  status: string;
  billed_micro: string;
  manifest_root: string | null;
  receipt: string | null;
  countersig: string | null;
  timing_sig?: string | null;
  receipt_hash: string | null;
  created_at: number;
}

export interface VerifyAnswer {
  ok: boolean;
  request_id: string | null;
  receipt_hash: string | null;
  /** Whether CUSP recorded this answer, and how it ended. */
  recorded: { status: string; created_at: number } | null;
  checks: AnswerCheck[];
  evidence: AnswerEvidence | null;
}

/** The provider's receipt keys: from config for one of CUSP's own (house) providers, else as last synced from Solana. */
async function signersOf(env: Env, provider: string): Promise<{ signers: string[]; house: boolean } | null> {
  const house = houseProviders(env).find((p) => p.provider === provider);
  if (house) return { signers: house.signers, house: true };
  const chain = await chainProvider(env.DB, provider).catch(() => null);
  return chain ? { signers: chain.signers, house: false } : null;
}

/** The root in the hour's anchor account on Solana; null when there is none, undefined when Solana could not be read. */
async function rootOnChain(env: Env, epoch: number): Promise<string | null | undefined> {
  const rpcUrl = (env as unknown as { SOLANA_RPC_URL?: string }).SOLANA_RPC_URL;
  if (!rpcUrl) return undefined;
  try {
    const programId = (env as unknown as { CUSP_PROGRAM_ID?: string }).CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM;
    const info = await new JsonRpc(rpcUrl).getAccountInfo(anchorPda(KIND_RECEIPTS, epoch, programId));
    return info ? anchoredRoot(info.data) : null;
  } catch (e) {
    console.error("anchor read", epoch, String(e));
    return undefined;
  }
}

async function rowById(db: D1Database, id: string): Promise<RequestRow | null> {
  return db.prepare("SELECT * FROM requests WHERE id = ?").bind(id).first<RequestRow>();
}

function evidenceFromRow(row: RequestRow): AnswerEvidence | null {
  if (!row.receipt) return null;
  return {
    receipt: JSON.parse(row.receipt) as SignedReceiptV1,
    countersignature: row.countersig ? JSON.parse(row.countersig) : null,
    timingStatement: row.timing_sig ? JSON.parse(row.timing_sig) : null,
    anchor: null,
    requestId: row.id,
    provider: row.provider ?? undefined,
    model: row.model,
    manifestRoot: row.manifest_root ?? undefined,
    costMicro: row.billed_micro,
  };
}

/** The request and answer the gateway keeps for the verifier (7 days), in the shapes `verify` takes. */
async function storedBodies(db: D1Database, row: RequestRow): Promise<{ request: BuyerRequest | null; response: unknown } | null> {
  const b = await db.prepare("SELECT request, response FROM request_bodies WHERE id = ?").bind(row.id).first<{ request: string; response: string | null }>().catch(() => null);
  if (!b) return null;
  // Stored after the gateway's defaults, without the model: the model is the one that answered.
  const request = { ...(JSON.parse(b.request) as Omit<BuyerRequest, "model">), model: row.model } as BuyerRequest;
  return { request, response: b.response ? JSON.parse(b.response) : null };
}

function noReceipt(row: RequestRow): VerifyAnswer {
  const says =
    row.status === "receipt_fault"
      ? "The provider's receipt failed the gateway's checks, so this answer was not charged and the receipt was not kept."
      : "This request has no receipt: it failed before an answer, and was not charged.";
  return { ok: false, request_id: row.id, receipt_hash: null, recorded: { status: row.status, created_at: row.created_at }, checks: [{ id: "receipt", label: "A receipt is there", status: "fail", says }], evidence: null };
}

/** Run the checks for a request id, or for evidence someone pasted. */
export async function verifyAnswer(env: Env, input: { requestId?: string; receipt?: unknown; response?: unknown; request?: BuyerRequest | null }): Promise<VerifyAnswer> {
  let evidence: AnswerEvidence;
  let response: unknown = input.response;
  let request = input.request ?? null;
  let row: RequestRow | null = null;
  let stored = false;
  const extra: AnswerCheck[] = [];

  if (input.requestId !== undefined) {
    row = await rowById(env.DB, input.requestId);
    if (!row) throw notFound("generation_not_found", "no request has this id");
    const e = evidenceFromRow(row);
    if (!e) return noReceipt(row);
    evidence = e;
    if (response === undefined || request === null) {
      const bodies = await storedBodies(env.DB, row);
      if (bodies) {
        stored = true;
        if (response === undefined && bodies.response !== null) response = bodies.response;
        if (request === null) request = bodies.request;
      }
    }
  } else {
    const found = evidenceOf(input.receipt);
    if (!found) {
      const v = verify(input.receipt);
      return { ok: false, request_id: null, receipt_hash: null, recorded: null, checks: v.checks, evidence: null };
    }
    evidence = found.evidence;
    if (response === undefined && found.response) response = found.response;
    // Is it the receipt CUSP recorded under this request id? Fill in what a pasted receipt does not carry.
    row = await rowById(env.DB, evidence.receipt.receipt.requestId);
    const hash = receiptV1Hash(evidence.receipt.receipt);
    if (!row || !row.receipt_hash) {
      extra.push({ id: "recorded", label: "CUSP recorded this receipt", status: "fail", says: "CUSP has no answer with a receipt under this request id." });
      row = null;
    } else if (row.receipt_hash !== hash) {
      extra.push({ id: "recorded", label: "CUSP recorded this receipt", status: "fail", says: "CUSP recorded a different receipt for this request id: this one was changed or made up." });
      row = null;
    } else {
      extra.push({ id: "recorded", label: "CUSP recorded this receipt", status: "pass", says: "It is exactly the receipt CUSP recorded for this request id." });
      const e = evidenceFromRow(row)!;
      evidence = {
        ...e,
        ...Object.fromEntries(Object.entries(evidence).filter(([, v]) => v !== undefined && v !== null)),
      } as AnswerEvidence;
    }
  }

  if (row?.receipt_hash) evidence.anchor = evidence.anchor ?? (await anchorFor(env.DB, row.created_at, row.receipt_hash));
  const r = evidence.receipt.receipt;
  const keys = await signersOf(env, r.provider);
  const opts: VerifyOptions = {
    request,
    registeredSigners: keys?.signers ?? null,
    gatewayKey: env.GATEWAY_KEY ? publicKeyOf(hexSeed(env.GATEWAY_KEY)) : null,
    anchoredRoot: evidence.anchor ? await rootOnChain(env, evidence.anchor.epoch) : undefined,
  };
  const v = verify(evidence, response, opts);
  const checks = v.checks.map((c) => {
    if (c.id === "registered" && c.status === "skip") return { ...c, says: "Not checked: CUSP has not seen this provider registered on Solana." };
    if (c.id === "registered" && keys?.house) {
      // CUSP's own nodes are listed in the gateway's config, not registered on Solana: say so, not more.
      return { ...c, label: "The key is one of CUSP's own", says: c.status === "pass" ? "This provider is CUSP's own node, and this is one of the receipt keys CUSP lists for it. Its keys are not registered on Solana." : "The key is not one of the receipt keys CUSP lists for its own node." };
    }
    if (!stored || (c.id !== "request" && c.id !== "response") || c.status === "skip") return c;
    const what = c.id === "request" ? "request" : "answer";
    return {
      ...c,
      label: c.id === "request" ? "Signed for the request sent" : "Signed for the answer sent",
      says: c.status === "pass" ? `The ${what} CUSP kept for this id hashes to the one in the receipt. (CUSP keeps it 7 days and never shows it here.)` : `The ${what} CUSP kept for this id does not hash to the one in the receipt.`,
    };
  });
  if (stored === false && input.requestId !== undefined) {
    for (const c of checks) if ((c.id === "request" || c.id === "response") && c.status === "skip") c.says = `Not checked: CUSP keeps the ${c.id === "request" ? "request" : "answer"} for 7 days only. Paste it to check.`;
  }
  const all = [...extra, ...checks];
  return {
    ok: all.every((c) => c.status !== "fail"),
    request_id: r.requestId,
    receipt_hash: v.receiptHash,
    recorded: row ? { status: row.status, created_at: row.created_at } : null,
    checks: all,
    evidence,
  };
}

export function registerReceiptRoutes<E extends { Bindings: Env }>(app: Hono<E>): void {
  app.get("/v1/receipts/verify", async (c) => {
    const id = (c.req.query("id") ?? c.req.query("request_id") ?? "").trim();
    if (!REQUEST_ID.test(id)) throw badRequest("invalid_request_id", "use ?id=<request id>, or POST a receipt");
    return c.json(await verifyAnswer(c.env, { requestId: id }));
  });

  app.post("/v1/receipts/verify", async (c) => {
    const text = await readBody(c.req.raw, VERIFY_BODY_BYTES);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw badRequest("invalid_json", "send JSON: { request_id } or { receipt, response?, request? }");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("invalid_body", "send { request_id } or { receipt, response?, request? }");
    const id = typeof body.request_id === "string" ? body.request_id.trim() : typeof body.id === "string" && body.receipt === undefined ? body.id.trim() : undefined;
    const request = body.request && typeof body.request === "object" && !Array.isArray(body.request) ? (body.request as BuyerRequest) : null;
    if (id !== undefined) {
      if (!REQUEST_ID.test(id)) throw badRequest("invalid_request_id", "request_id looks like 01MAMK4F…");
      return c.json(await verifyAnswer(c.env, { requestId: id, response: body.response, request }));
    }
    if (body.receipt === undefined) throw badRequest("missing_receipt", "send { request_id } or { receipt, response?, request? }");
    return c.json(await verifyAnswer(c.env, { receipt: body.receipt, response: body.response, request }));
  });
}
