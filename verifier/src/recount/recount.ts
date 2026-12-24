/**
 * Asynchronous token recount (the `metered` tier, docs/spec.md section 6). The node reports the engine's usage; the
 * verifier recounts the visible tokens with the model's pinned tokenizer and chat template, bills
 * min(reported, recount + allowance) through `meter()` (gateway/src/metering/meter.ts, measured in E3), and issues a
 * credit note for anything billed beyond that.
 *
 * Not recountable, and so outside the metered tier's coverage: responses with tool calls (their wire form is model
 * specific), and models with no pinned tokenizer. Cache hits are taken from the receipt, because the recount does not
 * see the gateway's prefix-cache state.
 */
import { meter, type Metered } from "@cusp/gateway/src/metering/meter";
import type { ChatMessage, PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import type { OfferTerms } from "../api/contract";
import { buyerCost, providerCost } from "../pricing";

export interface RecountInput {
  requestId: string;
  request: { messages: unknown[]; tools?: unknown[] | null };
  response: { content: string | null; reasoning: string | null; tool_calls: unknown[] | null; finish_reason: string | null };
  reported: { prompt: number; completion: number; cached: number };
  billedMicro: bigint;
  offer: OfferTerms;
}

export type RecountResult =
  | { recountable: false; reason: string }
  | {
      recountable: true;
      counted: { prompt: number; completion: number };
      metered: Metered;
      /** No token billed beyond the recount and its allowance. */
      usageOk: boolean;
      /** Micro-USDC owed back to the buyer, and to hold back from the provider; zero when usageOk. */
      buyerCreditMicro: bigint;
      providerCreditMicro: bigint;
    };

/** The text the model generated, reconstructed for counting: a thinking block in the template's own tags, then content. */
export function generatedText(tok: PinnedTokenizer, r: RecountInput["response"]): string {
  const content = r.content ?? "";
  if (!r.reasoning) return content;
  const thinks = (tok.templateText ?? "").includes("<think>");
  if (!thinks) return r.reasoning + content;
  // Cut off while thinking: no closing tag was generated.
  if (r.finish_reason === "length" && r.content === null) return `<think>\n${r.reasoning}`;
  return `<think>\n${r.reasoning}\n</think>\n\n${content}`;
}

/**
 * Prompt tokens as the engine rendered them. Templates with an `enable_thinking` switch (Qwen3) render an empty thinking
 * block into the prompt when thinking is off (`<think>\n\n</think>\n\n` after the assistant header, 4 tokens on Qwen3),
 * which engines run with thinking off (llama.cpp `--reasoning off`) bill as prompt. That rendering counts only for an
 * answer with no reasoning at all, and only when the engine reported at least that many prompt tokens.
 */
export function promptCount(tok: PinnedTokenizer, i: RecountInput, extra: Record<string, unknown> = {}): number {
  const messages = i.request.messages as ChatMessage[];
  const base = tok.promptIds(messages, extra).length;
  if (i.response.reasoning || !(tok.templateText ?? "").includes("enable_thinking")) return base;
  const off = tok.promptIds(messages, { ...extra, enable_thinking: false }).length;
  return off > base && i.reported.prompt >= off ? off : base;
}

/** The empty thinking block a template with an `enable_thinking` switch writes when there is nothing to think about. */
const EMPTY_THINK = "<think>\n\n</think>\n\n";

/**
 * Completion tokens as the engine generated them. With thinking left on in the engine but switched off in the message
 * (`/no_think`, which the gateway appends for `reasoning: { effort: "none" }`), Qwen3 generates the empty thinking block
 * itself: the engine bills those tokens (4 on Qwen3) and strips them from the answer. They count only for such a
 * request, only when the engine reported at least that many, and never when the block was already counted in the prompt.
 */
export function completionCount(tok: PinnedTokenizer, i: RecountInput, blockInPrompt: boolean): number {
  const text = generatedText(tok, i.response);
  const base = tok.count(text);
  if (blockInPrompt || i.response.reasoning || !(tok.templateText ?? "").includes("enable_thinking")) return base;
  if (!JSON.stringify(i.request.messages).includes("/no_think")) return base;
  const withBlock = tok.count(EMPTY_THINK + text);
  return i.reported.completion >= withBlock ? withBlock : base;
}

export function recount(tok: PinnedTokenizer, i: RecountInput): RecountResult {
  if (i.response.tool_calls && i.response.tool_calls.length) return { recountable: false, reason: "tool calls" };
  if (!tok.hasChatTemplate) return { recountable: false, reason: "no pinned chat template" };
  const extra = i.request.tools && i.request.tools.length ? { tools: i.request.tools } : {};
  const prompt = promptCount(tok, i, extra);
  const completion = completionCount(tok, i, prompt > tok.promptIds(i.request.messages as ChatMessage[], extra).length);
  const cached = Math.min(i.reported.cached, i.reported.prompt);
  const m = meter({ prompt: i.reported.prompt, completion: i.reported.completion }, { prompt, completion, cachedPrompt: cached }, i.response.finish_reason ?? "stop");
  const usageOk = m.disallowed.prompt === 0 && m.disallowed.completion === 0;
  const price = { priceIn: BigInt(i.offer.priceIn), priceOut: BigInt(i.offer.priceOut), priceCached: BigInt(i.offer.priceCached) };
  const fees = { feeBps: i.offer.feeBps, devShareBps: i.offer.devShareBps, royaltyBps: i.offer.royaltyBps };
  const fair = { promptTokens: m.billed.prompt, completionTokens: m.billed.completion, cachedTokens: m.billed.cachedPrompt };
  const asReported = { promptTokens: i.reported.prompt, completionTokens: i.reported.completion, cachedTokens: cached };
  const fairTotal = buyerCost(fair, price, fees).total;
  const buyerCreditMicro = usageOk ? 0n : i.billedMicro > fairTotal ? i.billedMicro - fairTotal : 0n;
  const pRep = providerCost(asReported, price);
  const pFair = providerCost(fair, price);
  const providerCreditMicro = usageOk ? 0n : pRep > pFair ? pRep - pFair : 0n;
  return { recountable: true, counted: { prompt, completion }, metered: m, usageOk, buyerCreditMicro, providerCreditMicro };
}
