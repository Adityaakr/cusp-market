/**
 * Reassemble an OpenAI chat completion from its stream chunks: content, reasoning (`reasoning_content` or
 * `reasoning`), tool-call deltas by index, finish reason and usage. The result is the `AssembledResponse` whose hash
 * the provider signed (`responseHashV1`, docs/spec.md section 4), so a buyer can check a streamed answer against its
 * receipt. Depends on nothing, so it runs in browsers, Node and Workers.
 */
import type { AssembledResponse } from "./receipt-v1";

export interface ChunkUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

export interface AssembledToolCall {
  id: string | null;
  type: string;
  function: { name: string; arguments: string };
}

export class ChatAssembler {
  private content = "";
  private sawContent = false;
  private reasoning = "";
  private sawReasoning = false;
  private tools = new Map<number, AssembledToolCall>();
  finishReason: string | null = null;
  usage: ChunkUsage | null = null;
  chunks = 0;

  /** Feed one parsed chunk. Returns true when it carried visible output (content, reasoning or a tool call). */
  push(chunk: unknown): boolean {
    this.chunks++;
    const c = chunk as { choices?: { delta?: Record<string, unknown>; finish_reason?: string | null }[]; usage?: ChunkUsage | null };
    if (c.usage) this.usage = c.usage;
    let output = false;
    for (const ch of c.choices ?? []) {
      const d = ch.delta ?? {};
      if (typeof d.content === "string" && d.content.length) {
        this.content += d.content;
        this.sawContent = true;
        output = true;
      }
      const r = typeof d.reasoning_content === "string" ? d.reasoning_content : typeof d.reasoning === "string" ? d.reasoning : null;
      if (r !== null && r.length) {
        this.reasoning += r;
        this.sawReasoning = true;
        output = true;
      }
      if (Array.isArray(d.tool_calls)) {
        for (const t of d.tool_calls as { index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }[]) {
          const i = t.index ?? 0;
          const acc = this.tools.get(i) ?? { id: null, type: "function", function: { name: "", arguments: "" } };
          if (t.id) acc.id = t.id;
          if (t.type) acc.type = t.type;
          if (t.function?.name) acc.function.name += t.function.name;
          if (t.function?.arguments) acc.function.arguments += t.function.arguments;
          this.tools.set(i, acc);
          output = true;
        }
      }
      if (ch.finish_reason) this.finishReason = ch.finish_reason;
    }
    return output;
  }

  toolCalls(): AssembledToolCall[] | null {
    if (!this.tools.size) return null;
    return [...this.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  }

  assembled(): AssembledResponse {
    return { content: this.sawContent ? this.content : null, reasoning: this.sawReasoning ? this.reasoning : null, tool_calls: this.toolCalls(), finish_reason: this.finishReason };
  }
}

/** Assemble a whole list of chunks at once. */
export function assembleChunks(chunks: unknown[]): AssembledResponse {
  const a = new ChatAssembler();
  for (const c of chunks) a.push(c);
  return a.assembled();
}

/** The `AssembledResponse` of a non-streaming `chat.completion` body (first choice). */
export function assembledFromCompletion(completion: unknown): AssembledResponse {
  const c = completion as { choices?: { message?: Record<string, unknown>; finish_reason?: string | null }[] };
  const ch = c.choices?.[0];
  const m = ch?.message ?? {};
  const reasoning = typeof m.reasoning_content === "string" ? m.reasoning_content : typeof m.reasoning === "string" ? m.reasoning : null;
  const tools = Array.isArray(m.tool_calls) && m.tool_calls.length ? (m.tool_calls as unknown[]) : null;
  return { content: typeof m.content === "string" ? m.content : null, reasoning, tool_calls: tools, finish_reason: ch?.finish_reason ?? null };
}
