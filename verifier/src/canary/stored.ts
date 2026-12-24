/**
 * Reference answers generated once from a manifest's pinned weights and stored, so the verifier can judge canaries
 * without a reference engine running (`scripts/build-references.ts`). Two answers are kept per prompt, with the
 * template's thinking switch on and off: both are honest ways to serve the same weights, and which one an engine uses
 * by default differs (Ollama thinks, `llama-server --reasoning off` does not). A canary is judged against the nearer one.
 *
 * The answers are not published: a node that had them could replay them. They live in the verifier's own storage.
 */
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import type { CaseResult } from "../admission/tools";
import { generatedText } from "../recount/recount";
import type { Output } from "./band";
import { CANARY_POOL, type CanaryPrompt } from "./prompts";
import type { ReferenceSource } from "./runner";

export interface ReferenceSet {
  v: 1;
  model: string;
  manifestRoot: string;
  /** What produced the answers, for the record. */
  engine: string;
  generatedAt: string;
  /** Every answer was generated with this many tokens at most, the longest canary. */
  maxTokens: number;
  /** One entry per way of serving the weights ("thinking", "plain"). */
  modes: Record<string, { outputs: Record<string, Output>; tools: CaseResult[] }>;
}

/** The first `maxTokens` tokens of a stored greedy answer: what the same engine answers to a shorter request. */
export function cutOutput(tok: PinnedTokenizer, o: Output, maxTokens: number): Output {
  const ids = tok.encode(generatedText(tok, { ...o, tool_calls: null }));
  if (ids.length <= maxTokens) return o;
  const text = tok.decode(ids.slice(0, maxTokens));
  const open = "<think>\n";
  const close = "\n</think>\n\n";
  if (!o.reasoning || !text.startsWith(open)) return { content: text, reasoning: null, finish_reason: "length" };
  const end = text.indexOf(close);
  if (end < 0) return { content: null, reasoning: text.slice(open.length), finish_reason: "length" };
  return { content: text.slice(end + close.length) || null, reasoning: text.slice(open.length, end), finish_reason: "length" };
}

/** Prompts every mode of the set has an answer for. */
export function storedPrompts(set: ReferenceSet): CanaryPrompt[] {
  const modes = Object.values(set.modes);
  return CANARY_POOL.filter((p) => modes.length > 0 && modes.every((m) => m.outputs[p.id]));
}

export function storedReference(sets: (manifestRoot: string) => ReferenceSet | null, tokenizer: (manifestRoot: string) => Promise<PinnedTokenizer>): ReferenceSource {
  return {
    async output(manifestRoot, prompt, maxTokens) {
      const set = sets(manifestRoot);
      const all = set ? Object.values(set.modes).map((m) => m.outputs[prompt.id]).filter((o): o is Output => !!o) : [];
      if (!all.length) throw new Error(`no stored reference for ${prompt.id} of manifest ${manifestRoot}`);
      if (maxTokens > set!.maxTokens) throw new Error(`stored references cover ${set!.maxTokens} tokens, not ${maxTokens}`);
      const tok = await tokenizer(manifestRoot);
      return all.map((o) => cutOutput(tok, o, maxTokens));
    },
  };
}

/** Throws unless `x` is a usable reference set. */
export function checkReferenceSet(x: unknown): ReferenceSet {
  const s = x as ReferenceSet;
  if (!s || s.v !== 1 || !/^[0-9a-f]{64}$/.test(s.manifestRoot ?? "") || typeof s.model !== "string" || !(s.maxTokens > 0) || !s.modes) throw new Error("not a reference set");
  if (storedPrompts(s).length < 16) throw new Error("a reference set needs at least 16 prompts answered in every mode");
  return s;
}
