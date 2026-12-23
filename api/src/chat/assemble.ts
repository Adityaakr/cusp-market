/**
 * Reassembles an OpenAI chat completion from its stream chunks, so the gateway can check the node's response hash
 * and answer non-streaming requests. Handles content, reasoning (`reasoning_content` or `reasoning`), tool-call
 * deltas by index, finish reason and the final usage chunk.
 */
import type { AssembledResponse } from "@cusp/sdk/receipt-v1";

export interface ChunkUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface ToolCallAcc {
  id: string | null;
  type: string;
  function: { name: string; arguments: string };
}

export class StreamAssembler {
  private content = "";
  private sawContent = false;
  private reasoning = "";
  private sawReasoning = false;
  private tools = new Map<number, ToolCallAcc>();
  finishReason: string | null = null;
  usage: ChunkUsage | null = null;
  chunks = 0;
  firstTokenAt: number | null = null;

  /** Feed one parsed chunk. Returns true when it carried visible output (content, reasoning or a tool call). */
  push(chunk: unknown, now = Date.now()): boolean {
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
    if (output && this.firstTokenAt === null) this.firstTokenAt = now;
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

  /** True when the node produced nothing billable. */
  empty(): boolean {
    return !this.sawContent && !this.sawReasoning && !this.tools.size;
  }

  /** A non-streaming `chat.completion` body. */
  completion(id: string, model: string, created: number): Record<string, unknown> {
    const a = this.assembled();
    const message: Record<string, unknown> = { role: "assistant", content: a.content };
    if (a.reasoning !== null) message.reasoning_content = a.reasoning;
    if (a.tool_calls) message.tool_calls = a.tool_calls;
    return {
      id,
      object: "chat.completion",
      created,
      model,
      choices: [{ index: 0, message, finish_reason: a.finish_reason }],
      usage: this.usage ?? undefined,
    };
  }
}
