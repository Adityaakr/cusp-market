/** Build and sign the receipt for one served request (docs/spec.md section 4). */
import { randomNonceHex, requestHashV1, responseHashV1, signReceiptV1, type AssembledResponse, type Ed25519Seed, type HashedRequest, type ReceiptTiming, type ReceiptV1, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import type { ChunkUsage, EngineTimings } from "./assemble";
import type { ServedModel } from "./config";

export interface ReceiptInput {
  requestId: string;
  provider: string;
  signer: string;
  model: ServedModel;
  engine: string;
  engineVersion: string | null;
  gpuClass: string | null;
  /** The request body exactly as the gateway sent it (model = CUSP model id). */
  body: Record<string, unknown>;
  response: AssembledResponse;
  usage: ChunkUsage;
  ttftMs: number;
  latencyMs: number;
  /** The engine's timings, when it reports them (llama.cpp): fill `prefillMs` and `queueMs`. */
  timings?: EngineTimings | null;
  servedAt: number;
  offerVersion: number;
  /**
   * When the request arrived and the first and last token went out, by this machine's clock (unix ms). Signed into
   * the receipt; `ttftMs` should be `firstTokenAt - receivedAt`.
   */
  timing?: ReceiptTiming | null;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * The parts of time to first token, from the engine's own timings (docs/spec.md section 4, optional fields):
 * - `prefillMs`: the engine's prompt-processing time (llama.cpp `prompt_ms`);
 * - `queueMs`: the rest of the time to first token before decoding started, so time to first token minus prefill minus
 *   one decode step (`predicted_per_token_ms`). It holds waiting for an engine slot plus the local hop to the engine.
 * Both are left out when the engine reports no timings, so such receipts hash as before.
 */
export function ttftParts(ttftMs: number, t: EngineTimings | null | undefined): { queueMs?: number; prefillMs?: number } {
  if (!t || !finite(t.prompt_ms)) return {};
  const prefillMs = Math.round(Math.min(t.prompt_ms, ttftMs));
  const step = finite(t.predicted_per_token_ms) ? t.predicted_per_token_ms : 0;
  return { queueMs: Math.max(0, Math.round(ttftMs - t.prompt_ms - step)), prefillMs };
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function buildReceipt(i: ReceiptInput): ReceiptV1 {
  const b = i.body;
  return {
    v: 1,
    requestId: i.requestId,
    provider: i.provider,
    signer: i.signer,
    model: i.model.id,
    manifestRoot: i.model.manifestRoot,
    quantization: i.model.quantization,
    kvCacheDtype: i.model.kvCacheDtype,
    engine: i.engine,
    engineVersion: i.engineVersion,
    gpuClass: i.gpuClass,
    servedVia: "self",
    upstream: null,
    sampling: {
      temperature: numOrNull(b.temperature),
      top_p: numOrNull(b.top_p),
      top_k: numOrNull(b.top_k),
      max_tokens: numOrNull(b.max_tokens ?? b.max_completion_tokens),
      seed: numOrNull(b.seed),
    },
    requestHash: requestHashV1(b as unknown as HashedRequest),
    responseHash: responseHashV1(i.response),
    // The engine's own counts (spec section 5): never recounted here.
    promptTokens: i.usage.prompt_tokens ?? 0,
    completionTokens: i.usage.completion_tokens ?? 0,
    cachedTokens: i.usage.prompt_tokens_details?.cached_tokens ?? 0,
    reasoningTokens: i.usage.completion_tokens_details?.reasoning_tokens ?? 0,
    finishReason: i.response.finish_reason,
    ttftMs: Math.max(0, Math.round(i.ttftMs)),
    latencyMs: Math.max(0, Math.round(i.latencyMs)),
    ...ttftParts(Math.max(0, Math.round(i.ttftMs)), i.timings),
    ...(i.timing ? { timing: i.timing } : {}),
    servedAt: i.servedAt,
    offerVersion: i.offerVersion,
    nonce: randomNonceHex(),
  };
}

export function signedReceipt(key: Ed25519Seed, i: ReceiptInput): SignedReceiptV1 {
  return signReceiptV1(key, buildReceipt(i));
}
