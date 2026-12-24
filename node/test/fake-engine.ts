/**
 * A deterministic OpenAI-compatible engine for offline tests. It speaks llama.cpp's shape by default (`/props`,
 * `/v1/models`, SSE with a final usage chunk) and records which requests the client aborted mid-stream.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeEngineOptions {
  /** Milliseconds between chunks. */
  delayMs?: number;
  /** Send no usage chunk (an engine without stream usage). */
  noUsage?: boolean;
  /** Return this HTTP status instead of streaming. */
  failStatus?: number;
  /** Emit a stream error after this many content chunks. */
  errorAfter?: number;
  slots?: number;
  /** Still loading: every request answers 503, as vLLM and llama.cpp do before the weights are in memory. */
  loading?: boolean;
  /** Extra milliseconds per chunk for each other stream in flight: a GPU that slows as the batch grows. */
  contentionMs?: number;
  modelName?: string;
  modelPath?: string;
  /** Add llama.cpp's `timings` object to the usage chunk. */
  timings?: { prompt_ms: number; predicted_per_token_ms: number };
}

export interface FakeRequest {
  body: Record<string, unknown>;
  aborted: boolean;
  chunksSent: number;
  finished: boolean;
}

export class FakeEngine {
  private server: Server | null = null;
  port = 0;
  requests: FakeRequest[] = [];
  /** Streams in flight right now. */
  active = 0;

  constructor(public o: FakeEngineOptions = {}) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", () => r()));
    this.port = (this.server!.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  private async handle(req: IncomingMessage, res: import("node:http").ServerResponse): Promise<void> {
    const name = this.o.modelName ?? "qwen3-8b";
    const json = (code: number, v: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (this.o.loading) return json(503, { error: { message: "loading model" } });
    if (req.method === "GET" && req.url === "/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(`# HELP llamacpp:requests_processing Number of requests processing.\n# TYPE llamacpp:requests_processing gauge\nllamacpp:requests_processing ${this.active}\n# TYPE llamacpp:requests_deferred gauge\nllamacpp:requests_deferred 0\nllamacpp:kv_cache_usage_ratio 0.25\n`);
      return;
    }
    if (req.method === "GET" && req.url === "/props") return json(200, { build_info: "b0000-fake", model_path: this.o.modelPath ?? "/models/Qwen3-8B-Q4_K_M.gguf", model_alias: name, model_ftype: "Q4_K - Medium", total_slots: this.o.slots ?? 4, default_generation_settings: { n_ctx: 8192 }, chat_template_caps: { supports_tools: true } });
    if (req.method === "GET" && req.url === "/v1/models") return json(200, { object: "list", data: [{ id: name, object: "model", owned_by: "llamacpp", meta: { n_ctx: 8192, ftype: "Q4_K - Medium" } }] });
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return json(404, { error: "not found" });
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw) as Record<string, unknown>;
    const rec: FakeRequest = { body, aborted: false, chunksSent: 0, finished: false };
    this.active++;
    res.on("close", () => this.active--);
    this.requests.push(rec);
    if (this.o.failStatus) return json(this.o.failStatus, { error: { message: "fake failure" } });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.on("close", () => {
      if (!rec.finished) rec.aborted = true;
    });
    const send = (chunk: unknown) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    const base = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model: name };
    const messages = body.messages as { content?: unknown }[];
    const last = String(messages[messages.length - 1]?.content ?? "");
    const maxTokens = Number(body.max_tokens ?? 64);
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    const words = tools ? [] : `you said ${last}`.split(" ").slice(0, maxTokens);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: null } }] });
    if (!tools) send({ ...base, choices: [{ index: 0, delta: { reasoning_content: "thinking" } }] });
    let n = 0;
    for (const [i, w] of words.entries()) {
      if (rec.aborted) return;
      if (this.o.errorAfter !== undefined && n >= this.o.errorAfter) {
        send({ error: { code: 500, message: "fake stream error" } });
        rec.finished = true;
        res.end();
        return;
      }
      send({ ...base, choices: [{ index: 0, delta: { content: (i ? " " : "") + w } }] });
      n++;
      rec.chunksSent = n;
      const wait = (this.o.delayMs ?? 0) + (this.o.contentionMs ?? 0) * Math.max(0, this.active - 1);
      if (wait) await sleep(wait);
    }
    if (tools) {
      send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "" } }] } }] });
      send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] } }] });
      send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] } }] });
    }
    const completion = tools ? 12 : words.length + 1;
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: tools ? "tool_calls" : words.length >= maxTokens ? "length" : "stop" }] });
    if (!this.o.noUsage) send({ ...base, choices: [], usage: { prompt_tokens: 10 + last.length, completion_tokens: completion, total_tokens: 10 + last.length + completion, prompt_tokens_details: { cached_tokens: 3 } }, ...(this.o.timings ? { timings: { prompt_n: 10 + last.length, ...this.o.timings, predicted_n: completion } } : {}) });
    res.write("data: [DONE]\n\n");
    rec.finished = true;
    res.end();
  }
}
