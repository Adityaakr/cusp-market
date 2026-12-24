/**
 * Server-sent events from `/v1/chat/completions` with `stream: true`, assembled in the browser exactly as the gateway
 * assembles them (api/src/chat/assemble.ts), so the receipt's response hash can be checked against what arrived.
 * The final usage chunk carries the `cusp` object (docs/spec.md section 4).
 */
import type { AssembledResponse } from "@cusp/sdk/receipt-v1";

import type { CuspMeta } from "./api-types";

export interface Usage {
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

/** Splits an SSE byte stream into `data:` payloads. Feed text as it arrives; call `flush` at the end. */
export class SseParser {
  private buf = "";

  push(text: string): string[] {
    this.buf += text.replace(/\r\n/g, "\n");
    const out: string[] = [];
    let i: number;
    while ((i = this.buf.indexOf("\n\n")) >= 0) {
      const event = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      const data = event
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) out.push(data);
    }
    return out;
  }

  flush(): string[] {
    const rest = this.buf;
    this.buf = "";
    return rest.trim() ? this.push(`${rest}\n\n`) : [];
  }
}

export class ChatAssembler {
  private content = "";
  private sawContent = false;
  private reasoning = "";
  private sawReasoning = false;
  private tools = new Map<number, ToolCallAcc>();
  finishReason: string | null = null;
  usage: Usage | null = null;
  meta: CuspMeta | null = null;
  done = false;
  firstTokenAt: number | null = null;

  /** Feed one `data:` payload. Returns true when it carried visible output. */
  pushData(data: string, now = Date.now()): boolean {
    if (data === "[DONE]") {
      this.done = true;
      return false;
    }
    let chunk: unknown;
    try {
      chunk = JSON.parse(data);
    } catch {
      return false;
    }
    return this.push(chunk, now);
  }

  push(chunk: unknown, now = Date.now()): boolean {
    const c = chunk as { choices?: { delta?: Record<string, unknown>; finish_reason?: string | null }[]; usage?: Usage | null; cusp?: CuspMeta };
    if (c.usage) this.usage = c.usage;
    if (c.cusp) this.meta = c.cusp;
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

  get text(): string {
    return this.content;
  }

  get thinking(): string {
    return this.reasoning;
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
}

/** Assemble a whole SSE body at once (tests, recorded exchanges). */
export function assembleSse(body: string): ChatAssembler {
  const p = new SseParser();
  const a = new ChatAssembler();
  for (const d of [...p.push(body), ...p.flush()]) a.pushData(d);
  return a;
}
