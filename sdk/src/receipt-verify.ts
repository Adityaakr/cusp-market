/**
 * `verify(receipt, response)`: check a CUSP answer offline, with nothing but the evidence and the answer you got.
 *
 * It takes the evidence in any shape CUSP hands it out (a completion body, a finished stream's chunks, the `cusp`
 * object, a `GET /v1/generation` record, a bare signed receipt, or any of these as JSON text) and runs every check it
 * can: the provider's signature, the request and answer hashes, the provider's signed timing, the gateway's
 * countersignature and timing statement, and the receipt's place in its hourly root. Each check passes, fails, or is
 * skipped because the input it needs was not given, and says which in plain words.
 *
 * Two checks need Solana, so they run only with what you read from it: `registeredSigners` (the provider's receipt
 * keys) and `anchoredRoot` (the root in the hour's anchor account). `cusp-receipt verify` reads both for you.
 *
 * Passing proves what the provider signed and when, and that it is the receipt CUSP recorded. It does not prove the
 * model ran (docs/spec.md section 6). Depends only on @noble, so it runs in browsers, Node and Workers.
 */
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { assembleChunks, assembledFromCompletion } from "./assemble";
import {
  decodeB64Json,
  receiptTimingProblem,
  receiptV1Hash,
  requestHashV1,
  responseHashV1,
  verifyCountersignature,
  verifyDetached,
  receiptV1Message,
  verifyTimingStatement,
  type AssembledResponse,
  type Countersignature,
  type SignedReceiptV1,
  type TimingStatement,
} from "./receipt-v1";
import { answeringModel, cuspOf, cuspOfChunks, hashedRequestFor, type BuyerRequest, type CuspMeta } from "./response";

export type CheckStatus = "pass" | "fail" | "skip";

export interface AnswerCheck {
  id: string;
  label: string;
  status: CheckStatus;
  /** What the check found, in plain words. */
  says: string;
}

export interface AnswerVerdict {
  /** True when no check failed. Skipped checks do not fail an answer. */
  ok: boolean;
  requestId: string | null;
  receiptHash: string | null;
  checks: AnswerCheck[];
}

/** The hourly anchor proof, as `GET /v1/generation` gives it. */
export interface AnchorEvidence {
  epoch: number;
  root: string;
  proof: string[];
  signature?: string | null;
  uri?: string | null;
  leaves_hash?: string | null;
}

/** Everything CUSP hands out about one answer. */
export interface AnswerEvidence {
  receipt: SignedReceiptV1;
  countersignature?: Countersignature | null;
  timingStatement?: TimingStatement | null;
  anchor?: AnchorEvidence | null;
  requestId?: string;
  provider?: string;
  model?: string;
  manifestRoot?: string;
  /** Micro-USDC billed, decimal string. */
  costMicro?: string;
  /** The model asked for, and why another answered, when the gateway said so. */
  requestedModel?: string;
  fallbackReason?: string | null;
}

export interface VerifyOptions {
  /** The request body you sent. Without it the request hash is skipped. */
  request?: BuyerRequest | null;
  /** The provider's receipt keys, read from Solana. Without them that check is skipped. */
  registeredSigners?: string[] | null;
  /** Pin the gateway's signing key (base58). */
  gatewayKey?: string | null;
  /** The payer the countersignature must name. */
  payer?: string | null;
  /**
   * The root read from the hour's anchor account on Solana: a hex root, null when there is no such account, or
   * undefined to skip the check.
   */
  anchoredRoot?: string | null;
  /**
   * How much faster than the gateway the provider may say it was, in ms. The gateway's clock runs from sending the
   * request to relaying the token, so it should never be the shorter one; this allows for clock granularity.
   */
  timingSlackMs?: number;
}

/** Default allowance for `timingSlackMs`. */
export const TIMING_SLACK_MS = 50;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const short = (s: string, n = 6) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
const isSignedReceipt = (v: unknown): v is SignedReceiptV1 => isObj(v) && isObj(v.receipt) && v.receipt.v === 1 && typeof v.signature === "string";

function parseText(s: string): unknown {
  const t = s.trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    // A response header carries the receipt as base64 JSON.
    try {
      return decodeB64Json(t);
    } catch {
      return null;
    }
  }
}

function fromMeta(m: CuspMeta & { timingStatement?: TimingStatement | null; anchor?: AnchorEvidence | null }): AnswerEvidence | null {
  if (!m.receipt) return null;
  return {
    receipt: m.receipt,
    countersignature: m.countersignature ?? null,
    timingStatement: m.timingStatement ?? null,
    anchor: m.anchor ?? null,
    requestId: m.requestId,
    provider: m.provider || undefined,
    model: m.model || undefined,
    manifestRoot: m.manifestRoot || undefined,
    costMicro: m.costMicro,
    requestedModel: m.requested_model ?? (m as { requestedModel?: string }).requestedModel,
    fallbackReason: m.fallback_reason ?? (m as { fallbackReason?: string | null }).fallbackReason ?? null,
  };
}

/**
 * The evidence in `value`, whatever shape it came in, or null when it holds no receipt. A completion body or a chunk
 * array also yields the answer itself (`response`).
 */
export function evidenceOf(value: unknown): { evidence: AnswerEvidence; response: AssembledResponse | null } | null {
  const v = typeof value === "string" ? parseText(value) : value;
  if (Array.isArray(v)) {
    const m = cuspOfChunks(v);
    const e = m && fromMeta(m);
    return e ? { evidence: e, response: assembleChunks(v) } : null;
  }
  if (!isObj(v)) return null;
  // The verify endpoint's own answer carries the evidence it checked.
  if (isObj(v.evidence)) return evidenceOf(v.evidence);
  const meta = cuspOf(v);
  if (meta) {
    const e = fromMeta(meta);
    return e ? { evidence: e, response: Array.isArray(v.choices) && v.choices.length ? assembledFromCompletion(v) : null } : null;
  }
  if (isSignedReceipt(v)) return { evidence: { receipt: v }, response: null };
  if (isSignedReceipt(v.receipt)) {
    // A `cusp` object, or a `GET /v1/generation` record (snake_case, `id`).
    if (typeof v.requestId === "string") return { evidence: fromMeta(v as unknown as CuspMeta)!, response: null };
    return {
      evidence: {
        receipt: v.receipt,
        countersignature: (v.countersignature as Countersignature | null) ?? null,
        timingStatement: ((v.timing_statement ?? v.timingStatement) as TimingStatement | null) ?? null,
        anchor: (v.anchor as AnchorEvidence | null) ?? null,
        requestId: typeof v.id === "string" ? v.id : undefined,
        provider: typeof v.provider === "string" ? v.provider : undefined,
        model: typeof v.model === "string" ? v.model : undefined,
        manifestRoot: typeof v.manifest_root === "string" ? v.manifest_root : undefined,
        costMicro: typeof v.cost_micro === "string" ? v.cost_micro : undefined,
      },
      response: null,
    };
  }
  return null;
}

/** The answer in any of the shapes a buyer holds: assembled, a completion body, a chunk array, or its text. */
export function responseOf(value: unknown): AssembledResponse | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const parsed = parseText(value);
    if (parsed !== null && typeof parsed === "object") return responseOf(parsed);
    return { content: value, finish_reason: null };
  }
  if (Array.isArray(value)) return assembleChunks(value);
  if (!isObj(value)) return null;
  if (Array.isArray(value.choices)) return assembledFromCompletion(value);
  if ("finish_reason" in value || "content" in value) return value as unknown as AssembledResponse;
  return null;
}

/* ---------- the hourly root (same tree as api/src/anchor/receipts.ts and sdk/src/program/merkle.ts) ---------- */

const enc = new TextEncoder();
function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}
function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** The anchor tree's leaf for a receipt hash: sha256(0x00 ‖ "cusp.rcpt.v1" ‖ receiptHash). */
export function receiptLeafHex(receiptHash: string): string {
  return bytesToHex(sha256(cat(Uint8Array.of(0), enc.encode("cusp.rcpt.v1"), hexToBytes(receiptHash))));
}

/** Fold a proof from the receipt's leaf up to the root it gives. */
export function rootFromProof(receiptHash: string, proof: string[]): string | null {
  try {
    let h = hexToBytes(receiptLeafHex(receiptHash));
    for (const p of proof) {
      const s = hexToBytes(p);
      h = compare(h, s) <= 0 ? sha256(cat(Uint8Array.of(1), h, s)) : sha256(cat(Uint8Array.of(1), s, h));
    }
    return bytesToHex(h);
  } catch {
    return null;
  }
}

/* ---------- the checks ---------- */

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");

/**
 * Check one CUSP answer offline. `receipt` is the evidence in any shape `evidenceOf` reads; `response` is the answer
 * as you got it (optional when `receipt` is the completion body or the chunks themselves).
 */
export function verify(receipt: unknown, response?: unknown, opts: VerifyOptions = {}): AnswerVerdict {
  const checks: AnswerCheck[] = [];
  const add = (id: string, label: string, status: CheckStatus, says: string) => checks.push({ id, label, status, says });
  const found = evidenceOf(receipt);
  if (!found) {
    add("receipt", "A receipt is there", "fail", "No CUSP receipt was found in what was given. Paste the whole receipt, the cusp object or a request id.");
    return { ok: false, requestId: null, receiptHash: null, checks };
  }
  const e = found.evidence;
  const signed = e.receipt;
  const r = signed.receipt;
  const hash = receiptV1Hash(r);
  const answer = response === undefined ? found.response : responseOf(response);

  const sigOk = verifyDetached(r.signer, receiptV1Message(r), signed.signature);
  add(
    "signature",
    "Signed by the provider",
    sigOk ? "pass" : "fail",
    sigOk
      ? `The provider's receipt key ${short(r.signer)} signed this receipt, and nothing in it has changed since.`
      : "The signature does not match: the receipt was changed after it was signed, or a different key signed it.",
  );

  if (opts.registeredSigners) {
    const ok = opts.registeredSigners.includes(r.signer);
    add("registered", "The key belongs to the provider", ok ? "pass" : "fail", ok ? "This receipt key is registered to the provider on Solana." : `The key ${short(r.signer)} is not one of the provider's registered receipt keys.`);
  } else {
    add("registered", "The key belongs to the provider", "skip", "Not checked: needs the provider's receipt keys, read from Solana.");
  }

  const same = (id: string, label: string, want: string | undefined, got: string, what: string) => {
    if (want === undefined) return;
    add(id, label, want === got ? "pass" : "fail", want === got ? `The receipt names the same ${what}: ${short(got, 10)}.` : `The receipt names ${what} ${short(got, 10)}, not ${short(want, 10)}.`);
  };
  same("request-id", "Same request id", e.requestId, r.requestId, "request id");
  same("provider", "Same provider", e.provider, r.provider, "provider");
  // With your request, the model it allows to answer; otherwise the model the gateway said answered.
  const model = opts.request ? answeringModel(opts.request, { model: e.model ?? r.model, requested_model: e.requestedModel, fallback_reason: e.fallbackReason ?? null }) : e.model;
  same("model", "Same model", model, r.model, "model");
  same("manifest", "Same model build", e.manifestRoot, r.manifestRoot, "model build (manifest)");

  if (opts.request) {
    const ok = requestHashV1(hashedRequestFor(opts.request, r, model ?? r.model)) === r.requestHash;
    add("request", "Signed for your request", ok ? "pass" : "fail", ok ? "The request hash in the receipt is the hash of the request you sent." : "The request hash in the receipt is not the hash of the request given: it was signed for a different request.");
  } else {
    add("request", "Signed for your request", "skip", "Not checked: needs the request you sent.");
  }

  if (answer) {
    const ok = responseHashV1(answer) === r.responseHash;
    add("response", "Signed for this answer", ok ? "pass" : "fail", ok ? "The answer hash in the receipt is the hash of the answer given." : "The answer given is not the one the provider signed: its hash differs.");
  } else {
    add("response", "Signed for this answer", "skip", "Not checked: needs the answer you got.");
  }

  const counts = [r.promptTokens, r.completionTokens, r.cachedTokens, r.reasoningTokens];
  const countsOk = counts.every((n) => Number.isInteger(n) && n >= 0) && r.cachedTokens <= r.promptTokens;
  add("tokens", "Token counts make sense", countsOk ? "pass" : "fail", countsOk ? `${r.promptTokens} tokens in (${r.cachedTokens} cached), ${r.completionTokens} out.` : "The token counts are not whole numbers, or more tokens are cached than were sent.");

  const problem = receiptTimingProblem(r);
  const t = r.timing;
  if (problem === undefined || !t) {
    add("timing", "The provider signed its timing", "skip", "This receipt has no signed timing: the provider's node predates it.");
  } else if (!sigOk) {
    add("timing", "The provider signed its timing", "fail", "The receipt carries times, but its signature does not match, so the provider did not sign them as shown.");
  } else if (problem) {
    add("timing", "The provider signed its timing", "fail", `The signed times do not hold together: ${problem}.`);
  } else {
    add(
      "timing",
      "The provider signed its timing",
      "pass",
      t.firstTokenAt === null
        ? `Request received at ${when(t.receivedAt)} by the provider's clock; no token was sent.`
        : `Request received at ${when(t.receivedAt)} by the provider's clock, first token ${t.firstTokenAt - t.receivedAt} ms later, last token ${t.lastTokenAt! - t.receivedAt} ms later.`,
    );
  }

  const cs = e.countersignature;
  if (!cs) {
    const free = e.costMicro === "0";
    add("countersignature", "Countersigned by CUSP", free ? "skip" : e.costMicro === undefined ? "skip" : "fail", free ? "Nothing was billed, so nothing was countersigned." : e.costMicro === undefined ? "Not checked: no countersignature was given." : `${e.costMicro} micro-USDC was billed without a countersignature.`);
  } else {
    const ok = verifyCountersignature(cs);
    const covers = cs.receiptHash === hash && cs.requestId === r.requestId;
    add("countersignature", "Countersigned by CUSP", ok && covers ? "pass" : "fail", !ok ? "The gateway's countersignature does not match its contents." : covers ? `CUSP's gateway key ${short(cs.signer)} signed for this exact receipt and billed ${cs.billedMicro} micro-USDC.` : "The countersignature is valid but for a different receipt.");
    if (e.costMicro !== undefined) add("billed", "Billed what it says", cs.billedMicro === e.costMicro ? "pass" : "fail", cs.billedMicro === e.costMicro ? `The countersigned bill is the cost shown: ${cs.billedMicro} micro-USDC.` : `The countersigned bill is ${cs.billedMicro} micro-USDC, but the cost shown is ${e.costMicro}.`);
    if (opts.gatewayKey) add("gateway-key", "The expected gateway key", cs.signer === opts.gatewayKey ? "pass" : "fail", cs.signer === opts.gatewayKey ? `The countersigning key is the gateway key that was expected (${short(opts.gatewayKey)}).` : `The countersigning key ${short(cs.signer)} is not the gateway key that was expected (${short(opts.gatewayKey)}).`);
    if (opts.payer) add("payer", "Billed to you", cs.payer === opts.payer ? "pass" : "fail", cs.payer === opts.payer ? "The countersignature names your account." : `The countersignature names account ${short(cs.payer)}.`);
  }

  const ts = e.timingStatement;
  if (!ts) {
    add("gateway-timing", "CUSP signed its own timing", "skip", "No gateway timing statement was given: answers served before it began, and receipts pasted on their own, have none.");
  } else {
    const ok = verifyTimingStatement(ts);
    const names = ts.receiptHash === hash && ts.requestId === r.requestId && ts.requestHash === r.requestHash && ts.provider === r.provider;
    const key = (cs && ts.signer !== cs.signer) || (opts.gatewayKey && ts.signer !== opts.gatewayKey) ? false : true;
    const okAll = ok && names && key;
    add(
      "gateway-timing",
      "CUSP signed its own timing",
      okAll ? "pass" : "fail",
      !ok
        ? "The gateway's timing statement does not match its signature."
        : !names
          ? "The gateway's timing statement is for a different receipt or request."
          : !key
            ? "The timing statement is signed by a different key than the countersignature."
            : `By the gateway's clock: sent to the provider ${ts.dispatchedAt - ts.acceptedAt} ms after the request arrived, ${ts.firstTokenAt === null ? "no token relayed" : `first token relayed ${ts.firstTokenAt - ts.dispatchedAt} ms after sending`}, done ${ts.doneAt - ts.acceptedAt} ms after arrival.`,
    );
    if (okAll && t && problem === null && t.firstTokenAt !== null && t.lastTokenAt !== null && ts.firstTokenAt !== null && ts.lastTokenAt !== null) {
      const slack = opts.timingSlackMs ?? TIMING_SLACK_MS;
      const pFirst = t.firstTokenAt - t.receivedAt;
      const gFirst = ts.firstTokenAt - ts.dispatchedAt;
      const pLast = t.lastTokenAt - t.receivedAt;
      const gLast = ts.lastTokenAt - ts.dispatchedAt;
      const fits = pFirst <= gFirst + slack && pLast <= gLast + slack;
      add(
        "timing-fits",
        "The two clocks agree",
        fits ? "pass" : "fail",
        fits
          ? `The provider's ${pFirst} ms to first token fits inside the ${gFirst} ms the gateway measured, and its ${pLast} ms to last token inside the gateway's ${gLast} ms.`
          : `The provider says ${pFirst} ms to first token and ${pLast} ms to last, but the gateway, which sent the request and relayed the tokens, measured only ${gFirst} ms and ${gLast} ms.`,
      );
    }
  }

  const a = e.anchor;
  if (!a) {
    add("anchor", "In the hourly root", "skip", "Not anchored yet, or no anchor was given: each hour's receipts go on Solana in one root about 10 minutes after the hour ends.");
  } else {
    const root = rootFromProof(hash, a.proof);
    const ok = root !== null && root === a.root;
    add("anchor", "In the hourly root", ok ? "pass" : "fail", ok ? `This receipt is one of the leaves of the root for hour ${a.epoch} (${a.proof.length} proof steps).` : `This receipt does not fold up to the root given for hour ${a.epoch}: it is not the receipt that was anchored.`);
  }
  if (opts.anchoredRoot === undefined) {
    add("anchor-chain", "The same root is on Solana", "skip", a ? "Not checked offline: needs the root read from the hour's anchor account on Solana." : "Not checked: there is no anchor yet.");
  } else if (opts.anchoredRoot === null) {
    add("anchor-chain", "The same root is on Solana", a ? "fail" : "skip", a ? `Solana has no anchor account for hour ${a.epoch} yet.` : "Not checked: there is no anchor yet.");
  } else {
    const ok = !!a && opts.anchoredRoot === a.root;
    add("anchor-chain", "The same root is on Solana", ok ? "pass" : "fail", ok ? "The root on Solana is the same one, so this receipt is fixed there." : "The root on Solana differs from the one this receipt folds up to.");
  }

  return { ok: checks.every((c) => c.status !== "fail"), requestId: r.requestId, receiptHash: hash, checks };
}
