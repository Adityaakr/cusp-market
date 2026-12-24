/**
 * Reassembles a streamed chat completion exactly as the gateway and the node do for the receipt's response hash
 * (docs/spec.md section 4): content, reasoning (`reasoning_content` or `reasoning`), tool-call deltas merged by
 * index, finish reason and the final usage chunk.
 */
import type { AssembledResponse } from "@cusp/sdk/receipt-v1";

export interface ChunkUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

export interface ToolCall {
  id: string | null;
  type: string;
  function: { name: string; arguments: string };
}

export class Assembler {
  private content = "";
  private sawContent = false;
  private reasoning = "";
  private sawReasoning = false;
  private tools = new Map<number, ToolCall>();
  finishReason: string | null = null;
  usage: ChunkUsage | null = null;
  /** The gateway's `cusp` object from the final chunk. */
  cusp: unknown = null;
  firstOutputAt: number | null = null;

  push(chunk: unknown, now = Date.now()): void {
    const c = chunk as { choices?: { delta?: Record<string, unknown>; message?: Record<string, unknown>; finish_reason?: string | null }[]; usage?: ChunkUsage | null; cusp?: unknown };
    if (c.usage) this.usage = c.usage;
    if (c.cusp) this.cusp = c.cusp;
    let output = false;
    for (const ch of c.choices ?? []) {
      const d = ch.delta ?? ch.message ?? {};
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
    if (output && this.firstOutputAt === null) this.firstOutputAt = now;
  }

  toolCalls(): ToolCall[] | null {
    if (!this.tools.size) return null;
    return [...this.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  }

  assembled(): AssembledResponse & { reasoning: string | null; tool_calls: ToolCall[] | null } {
    return { content: this.sawContent ? this.content : null, reasoning: this.sawReasoning ? this.reasoning : null, tool_calls: this.toolCalls(), finish_reason: this.finishReason };
  }
}

/** Yields each `data:` payload of a server-sent event stream, parsed, until `[DONE]`. */
export async function* sseJson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        yield JSON.parse(data);
      } catch {
        /* keep-alive or partial noise */
      }
    }
  }
}
