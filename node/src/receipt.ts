/** Build and sign the receipt for one served request (docs/spec.md section 4). */
import { randomNonceHex, requestHashV1, responseHashV1, signReceiptV1, type AssembledResponse, type Ed25519Seed, type HashedRequest, type ReceiptV1, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import type { ChunkUsage } from "./assemble";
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
  servedAt: number;
  offerVersion: number;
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
    servedAt: i.servedAt,
    offerVersion: i.offerVersion,
    nonce: randomNonceHex(),
  };
}

export function signedReceipt(key: Ed25519Seed, i: ReceiptInput): SignedReceiptV1 {
  return signReceiptV1(key, buildReceipt(i));
}
