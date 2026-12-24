/**
 * Client of the reference re-scoring service (verifier/difr, `python -m cusp_difr.server`), and the step that turns a
 * served request into the token ids it scores.
 */
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";
import type { ReceiptV1 } from "@cusp/sdk/receipt-v1";

import type { FeedRecord } from "../api/contract";
import { generatedText } from "../recount/recount";

export interface ScoreItem {
  prompt_token_ids: number[];
  output_token_ids: number[];
  temperature: number;
  top_k: number | null;
  top_p: number | null;
  seed: number | null;
}

export interface ScoredItem {
  margins: (number | null)[];
  exact: boolean[];
  probs: number[];
}

export interface DifrScorer {
  health(): Promise<Record<string, unknown>>;
  score(items: ScoreItem[]): Promise<ScoredItem[]>;
}

export class HttpDifrScorer implements DifrScorer {
  constructor(private readonly url: string, private readonly timeoutMs = 120_000) {}

  async health(): Promise<Record<string, unknown>> {
    const r = await fetch(`${this.url.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`difr health: HTTP ${r.status}`);
    return ((await r.json()) as { engine: Record<string, unknown> }).engine;
  }

  async score(items: ScoreItem[]): Promise<ScoredItem[]> {
    const r = await fetch(`${this.url.replace(/\/$/, "")}/score`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }), signal: AbortSignal.timeout(this.timeoutMs) });
    if (!r.ok) throw new Error(`difr score: HTTP ${r.status} ${await r.text()}`);
    return ((await r.json()) as { items: ScoredItem[] }).items;
  }
}

/**
 * Engines whose seeded sampler the reference reproduces (vLLM's per-request generator). Requests served on any other
 * engine (llama.cpp, MLX) are scored seedless: each token's margin behind the reference's own top choice, against the
 * calibration of that engine class, which absorbs the sampling spread.
 */
export const reproducibleSampler = (engine: string | null | undefined) => engine === "vllm";

/** The item to score for a served request, or why it cannot be scored. */
export function scoreItemFor(tok: PinnedTokenizer, request: Pick<FeedRecord["request"], "messages" | "tools">, response: NonNullable<FeedRecord["response"]>, receipt: ReceiptV1): { ok: true; item: ScoreItem } | { ok: false; reason: string } {
  if (response.tool_calls?.length || request.tools?.length) return { ok: false, reason: "tool calls are not re-scored" };
  const s = receipt.sampling;
  const temperature = s.temperature ?? 1;
  const seeded = reproducibleSampler(receipt.engine);
  if (seeded && temperature > 0 && s.seed === null) return { ok: false, reason: "sampled without a seed" };
  const output = tok.encode(generatedText(tok, response));
  if (!output.length) return { ok: false, reason: "empty output" };
  return { ok: true, item: { prompt_token_ids: tok.promptIds(request.messages as never), output_token_ids: output, temperature, top_k: s.top_k, top_p: s.top_p, seed: seeded ? s.seed : null } };
}
