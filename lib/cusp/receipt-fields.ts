/**
 * One plain sentence per receipt v1 field (docs/spec.md section 4), shown inline next to every receipt. The test
 * checks that every field of ReceiptV1 has one, so a new field cannot ship unexplained.
 */
import type { ReceiptV1 } from "@cusp/sdk/receipt-v1";

export const RECEIPT_FIELDS: Record<keyof ReceiptV1, string> = {
  v: "Receipt format version. Version 1 is the format in the spec.",
  requestId: "The gateway's id for this request. Look it up later with GET /v1/generation?id=.",
  provider: "The provider's on-chain authority: the account that staked and posted the price.",
  signer: "The receipt key that signed. It must be registered to the provider on chain, one provider per key.",
  model: "The CUSP model id the provider says served the request.",
  manifestRoot: "Merkle root over every pinned file of the build it loaded (weights, tokenizer, chat template) at a Hugging Face commit.",
  quantization: "The number format of the weights it says it ran, such as bf16, fp8 or int4.",
  kvCacheDtype: "The number format of its attention cache, when the engine reports it.",
  engine: "The inference engine: vLLM, SGLang, llama.cpp, Ollama, MLX, LM Studio, Workers AI, or an upstream.",
  engineVersion: "The engine's version. Re-execution bands are calibrated per engine version.",
  gpuClass: "The hardware class it says it ran on.",
  servedVia: "self when the provider ran the model itself; upstream when it resold another service.",
  upstream: "The upstream service's name when it resold one.",
  sampling: "The sampling settings applied, including the seed the gateway assigned when you set none.",
  requestHash: "SHA-256 of your request after the gateway's defaults. Your browser recomputes it from what it sent.",
  responseHash: "SHA-256 of the assembled answer (content, reasoning, tool calls, finish reason). Your browser recomputes it from what arrived.",
  promptTokens: "Input tokens, as the engine counted them. Billing uses these; the metered tier recounts them.",
  completionTokens: "Output tokens, as the engine counted them.",
  cachedTokens: "Input tokens served from the provider's prompt cache, billed at the cached price.",
  reasoningTokens: "Output tokens spent on hidden reasoning, when the model reports them.",
  finishReason: "Why generation stopped: stop, length, tool_calls and so on.",
  ttftMs: "Milliseconds from the node receiving the request to its first token.",
  queueMs: "Milliseconds the request waited in the node's queue before the engine started on it. Optional: older receipts leave it out.",
  prefillMs: "Milliseconds the engine spent reading the prompt before it began generating. Optional: older receipts leave it out.",
  latencyMs: "Milliseconds from the node receiving the request to its last token.",
  timing: "When the node received the request and sent its first and last token, by its own clock in unix milliseconds, signed with the rest. Optional: older nodes leave it out.",
  servedAt: "When the node finished, in unix milliseconds.",
  offerVersion: "The version of the provider's on-chain price offer that was billed.",
  nonce: "16 random bytes, so no two receipts are ever identical.",
};

/** The receipt's fields in display order, with values rendered for people. */
export function receiptRows(r: ReceiptV1): { key: keyof ReceiptV1; value: string; help: string }[] {
  return (Object.keys(RECEIPT_FIELDS) as (keyof ReceiptV1)[]).map((key) => {
    const v = r[key];
    const value = v === null || v === undefined ? "null" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return { key, value, help: RECEIPT_FIELDS[key] };
  });
}
