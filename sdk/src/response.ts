/**
 * What a buyer checks on every CUSP answer (docs/spec.md section 4). The gateway puts a `cusp` object on the
 * non-streaming body, or on the final usage chunk of a stream. It carries the provider's signed receipt v1 and the
 * gateway's countersignature over what it billed. `checkCuspResponse` recomputes the request and response hashes
 * from what the buyer itself sent and received, so a receipt for some other request or answer fails.
 *
 * Passing these checks gives the `signed` tier: the provider claimed this model and manifest for this exact request
 * and response, and cannot deny it. It does not prove that the model ran (section 6).
 *
 * Depends only on @noble, so it runs in browsers, Node and Workers.
 */
import { assembleChunks, assembledFromCompletion } from "./assemble";
import {
  receiptV1Hash,
  requestHashV1,
  verifyCountersignature,
  verifyReceiptV1,
  type AssembledResponse,
  type CheckResult,
  type Countersignature,
  type HashedRequest,
  type ReceiptV1,
  type SignedReceiptV1,
} from "./receipt-v1";

/** The `cusp` object on a response (docs/spec.md section 4). */
export interface CuspMeta {
  requestId: string;
  provider: string;
  model: string;
  manifestRoot: string;
  /** Verification tier (section 6), e.g. `signed`; `none` when the request was not billed. */
  tier: string;
  /** Micro-USDC billed, decimal string. */
  costMicro: string;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
  /** The gateway's own checks, when it reports them. */
  checks?: { name: string; ok: boolean; detail?: string }[];
}

/** The `cusp` object of a completion body or chunk, or null. */
export function cuspOf(value: unknown): CuspMeta | null {
  const c = (value as { cusp?: unknown } | null)?.cusp;
  return c && typeof c === "object" && typeof (c as CuspMeta).requestId === "string" ? (c as CuspMeta) : null;
}

/** The `cusp` object of a stream: it rides on the final usage chunk. */
export function cuspOfChunks(chunks: unknown[]): CuspMeta | null {
  for (let i = chunks.length - 1; i >= 0; i--) {
    const m = cuspOf(chunks[i]);
    if (m) return m;
  }
  return null;
}

/** The chat request as the buyer sent it (OpenAI shape). Only the fields in the request hash matter here. */
export interface BuyerRequest {
  model: string;
  messages: unknown;
  tools?: unknown;
  tool_choice?: unknown;
  response_format?: unknown;
  max_tokens?: number | null;
  max_completion_tokens?: number | null;
  temperature?: number | null;
  top_p?: number | null;
  top_k?: number | null;
  seed?: number | null;
  stop?: unknown;
}

/**
 * The request the gateway hashed, rebuilt from the buyer's own body. The gateway fills `max_tokens` and `seed` when
 * the buyer set none, and the receipt's signed `sampling` says which values it used; a field the buyer did set is
 * taken from the buyer, so a gateway that changed it makes the request check fail.
 */
export function hashedRequestFor(request: BuyerRequest, receipt: ReceiptV1): HashedRequest {
  const s = receipt.sampling;
  const pick = <T>(mine: T | null | undefined, signed: T | null): T | null => (mine === undefined || mine === null ? signed : mine);
  return {
    model: request.model,
    messages: request.messages,
    tools: request.tools ?? null,
    tool_choice: request.tool_choice ?? null,
    response_format: request.response_format ?? null,
    max_tokens: pick(request.max_completion_tokens ?? request.max_tokens, s.max_tokens),
    temperature: pick(request.temperature, s.temperature),
    top_p: pick(request.top_p, s.top_p),
    top_k: pick(request.top_k, s.top_k),
    seed: pick(request.seed, s.seed),
    stop: request.stop ?? null,
  };
}

export interface CuspCheckOptions {
  /** The request body the buyer sent. Without it the request hash is not checked. */
  request?: BuyerRequest;
  /** The assembled answer. Without it the response hash is not checked. */
  response?: AssembledResponse;
  /** Pin the gateway's countersigning key (base58). Without it any valid countersignature passes. */
  gatewayKey?: string;
  /** Receipt keys registered on chain for the provider; checks the signer is one of them. */
  registeredSigners?: string[];
  /** Expect this model id (the one the buyer asked for). Defaults to `request.model`. */
  model?: string;
  /** The payer the countersignature must name (the buyer's account). */
  payer?: string;
}

/** Check a `cusp` object: receipt signature, hashes against what the buyer sent and got, and the countersignature. */
export function checkCuspMeta(meta: CuspMeta, opts: CuspCheckOptions = {}): CheckResult {
  const checks: CheckResult["checks"] = [];
  if (!meta.receipt) {
    checks.push({ name: "receipt present", ok: false, detail: `tier ${meta.tier}` });
    return { ok: false, checks };
  }
  const r = meta.receipt.receipt;
  const model = opts.model ?? opts.request?.model;
  const v = verifyReceiptV1(meta.receipt, {
    registeredSigners: opts.registeredSigners,
    provider: meta.provider,
    requestId: meta.requestId,
    model,
    manifestRoot: meta.manifestRoot,
    requestHash: opts.request ? requestHashV1(hashedRequestFor(opts.request, r)) : undefined,
    response: opts.response,
  });
  checks.push(...v.checks);
  const cs = meta.countersignature;
  if (!cs) {
    checks.push({ name: "countersignature present", ok: meta.costMicro === "0", detail: meta.costMicro === "0" ? "nothing billed" : `billed ${meta.costMicro} without a countersignature` });
  } else {
    checks.push({ name: "countersignature", ok: verifyCountersignature(cs) });
    checks.push({ name: "countersigned receipt", ok: cs.receiptHash === receiptV1Hash(r) });
    checks.push({ name: "countersigned request id", ok: cs.requestId === meta.requestId });
    checks.push({ name: "billed matches cost", ok: cs.billedMicro === meta.costMicro, detail: `${cs.billedMicro} vs ${meta.costMicro}` });
    if (opts.gatewayKey !== undefined) checks.push({ name: "gateway key", ok: cs.signer === opts.gatewayKey, detail: cs.signer });
    if (opts.payer !== undefined) checks.push({ name: "payer", ok: cs.payer === opts.payer, detail: cs.payer });
  }
  return { ok: checks.every((c) => c.ok), checks };
}

/** Check a non-streaming completion body against the request that produced it. */
export function checkCompletion(completion: unknown, opts: Omit<CuspCheckOptions, "response"> = {}): CheckResult & { cusp: CuspMeta | null } {
  const meta = cuspOf(completion);
  if (!meta) return { ok: false, checks: [{ name: "cusp object present", ok: false }], cusp: null };
  return { ...checkCuspMeta(meta, { ...opts, response: assembledFromCompletion(completion) }), cusp: meta };
}

/** Check a finished stream (every parsed chunk, in order) against the request that produced it. */
export function checkChunks(chunks: unknown[], opts: Omit<CuspCheckOptions, "response"> = {}): CheckResult & { cusp: CuspMeta | null } {
  const meta = cuspOfChunks(chunks);
  if (!meta) return { ok: false, checks: [{ name: "cusp object present", ok: false }], cusp: null };
  return { ...checkCuspMeta(meta, { ...opts, response: assembleChunks(chunks) }), cusp: meta };
}
