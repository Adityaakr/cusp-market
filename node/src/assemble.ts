/**
 * Reassembles the assistant message from stream chunks, exactly as the gateway does (`api/src/chat/assemble.ts`), so
 * the receipt's `responseHash` matches what the gateway relayed. `test/assemble.test.ts` runs both on the same
 * streams to keep them in step.
 */
import type { AssembledResponse } from "@cusp/sdk/receipt-v1";

/** llama.cpp's per-request timings, on its last chunk (`timings`). Other engines send none. */
export interface EngineTimings {
  prompt_n?: number;
  prompt_ms?: number;
  predicted_n?: number;
  predicted_ms?: number;
  predicted_per_token_ms?: number;
  cache_n?: number;
}

export interface ChunkUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
}

interface ToolCallAcc {
  id: string | null;
  type: string;
  function: { name: string; arguments: string };
}

export class Assembler {
  private content = "";
  private sawContent = false;
  private reasoning = "";
  private sawReasoning = false;
  private tools = new Map<number, ToolCallAcc>();
  finishReason: string | null = null;
  usage: ChunkUsage | null = null;
  timings: EngineTimings | null = null;
  chunks = 0;

  /** Feed one parsed chunk. Returns true when it carried visible output (content, reasoning or a tool call). */
  push(chunk: unknown): boolean {
    this.chunks++;
    const c = chunk as { choices?: { delta?: Record<string, unknown>; finish_reason?: string | null }[]; usage?: ChunkUsage | null; timings?: EngineTimings | null };
    if (c.usage) this.usage = c.usage;
    if (c.timings && typeof c.timings === "object") this.timings = c.timings;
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

  toolCalls(): ToolCallAcc[] | null {
    if (!this.tools.size) return null;
    return [...this.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  }

  assembled(): AssembledResponse {
    return {
      content: this.sawContent ? this.content : null,
      reasoning: this.sawReasoning ? this.reasoning : null,
      tool_calls: this.toolCalls(),
      finish_reason: this.finishReason,
    };
  }

  empty(): boolean {
    return !this.sawContent && !this.sawReasoning && !this.tools.size;
  }
}
