/**
 * STUB ENGINE. It is not a language model. It stands in for one in CI and on machines where no model may run, so the
 * harness, the node and the gateway can be exercised end to end. Its replies come from the answer key and its timing
 * from a simple simulation, so its numbers say nothing about any real model or GPU.
 *
 * The simulation has the parts that shape real timings:
 * - `slots` requests run at once and the rest wait in arrival order;
 * - prefill reads only the tokens missing from the prefix cache, one prompt at a time;
 * - the cache holds whole blocks, each identified by itself and everything before it, and drops the least recently
 *   used; a prompt fills the cache only once it has been read, so simultaneous copies all miss;
 * - every extra active reply slows the others.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { LoadedQuality } from "./quality";

export interface StubOptions {
  slots: number;
  /** Prompt tokens read per second. */
  prefillTps: number;
  /** Time per output token with one active reply, in ms, and the added share for each further active reply. */
  gapMs: number;
  gapSlope: number;
  prefixCache: boolean;
  blockTokens: number;
  cacheBlocks: number;
  /** Share of questions answered wrongly, share of requests refused with HTTP 500, share that never answer. */
  errorRate: number;
  failRate: number;
  hangRate: number;
}

export const DEFAULT_STUB: StubOptions = { slots: 8, prefillTps: 20_000, gapMs: 6, gapSlope: 0.08, prefixCache: true, blockTokens: 16, cacheBlocks: 4096, errorRate: 0, failRate: 0, hangRate: 0 };
export const STUB_MODEL = "cusp-stub";

/** Roughly model-sized pieces: up to six letters, single digits, single symbols. */
export const stubTokens = (s: string): string[] => s.match(/\s*(?:[A-Za-z]{1,6}|\d|[^\sA-Za-z\d])/g) ?? [];

/** A stable fraction in [0, 1) for a string, so the same request always meets the same fate. */
const fraction = (s: string) => parseInt(createHash("sha256").update(s).digest("hex").slice(0, 12), 16) / 2 ** 48;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

export class StubEngine {
  readonly o: StubOptions;
  private server: Server | null = null;
  private port = 0;
  private active = 0;
  private waiters: (() => void)[] = [];
  private prefill: Promise<void> = Promise.resolve();
  /** Cached block ids, least recently used first. */
  private cache = new Set<string>();
  private liveTokens = 0;
  private counters = { queries: 0, hits: 0 };

  constructor(
    private readonly quality: LoadedQuality,
    options: Partial<StubOptions> = {},
  ) {
    this.o = { ...DEFAULT_STUB, ...options };
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(port = 0): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  /** Forget every cached prefix. */
  clearCache(): void {
    this.cache.clear();
  }

  private blocks(tokens: string[]): string[] {
    const out: string[] = [];
    let prev = "";
    for (let i = 0; i + this.o.blockTokens <= tokens.length; i += this.o.blockTokens) {
      prev = createHash("sha256").update(prev).update(tokens.slice(i, i + this.o.blockTokens).join("")).digest("hex");
      out.push(prev);
    }
    return out;
  }

  /** Leading tokens already cached. At least one prompt token is always read, as real engines do. */
  private lookup(blocks: string[], promptTokens: number): number {
    if (!this.o.prefixCache) return 0;
    let n = 0;
    while (n < blocks.length && this.cache.has(blocks[n]!)) n++;
    while (n * this.o.blockTokens >= promptTokens) n--;
    return Math.max(0, n) * this.o.blockTokens;
  }

  private store(blocks: string[]): void {
    if (!this.o.prefixCache) return;
    for (const b of blocks) {
      this.cache.delete(b);
      this.cache.add(b);
    }
    for (const b of this.cache) {
      if (this.cache.size <= this.o.cacheBlocks) break;
      this.cache.delete(b);
    }
  }

  private async slot(): Promise<void> {
    if (this.active < this.o.slots) {
      this.active++;
      return;
    }
    await new Promise<void>((r) => this.waiters.push(r));
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active--;
  }

  /** The reference answer to the question in the last message, or its wrong answer for the unlucky share. */
  private answer(messages: { content?: unknown }[]): string {
    const last = String(messages.at(-1)?.content ?? "");
    const q = this.quality.set.questions.find((x) => last.includes(x.question));
    if (!q) return `[stub] no answer known for: ${last.slice(0, 80)}`;
    return fraction(`wrong|${q.id}`) < this.o.errorRate ? q.wrong : q.answer;
  }

  metrics(): string {
    const kv = Math.min(1, (this.cache.size + Math.ceil(this.liveTokens / this.o.blockTokens)) / this.o.cacheBlocks);
    return [
      ["kv_cache_usage", "gauge", kv],
      ["requests_running", "gauge", this.active],
      ["requests_waiting", "gauge", this.waiters.length],
      ["prefix_cache_queries_total", "counter", this.counters.queries],
      ["prefix_cache_hits_total", "counter", this.counters.hits],
    ].map(([n, t, v]) => `# TYPE cusp_stub:${n} ${t}\ncusp_stub:${n} ${v}\n`).join("");
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const json = (code: number, v: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (req.method === "GET" && req.url === "/v1/models") return json(200, { object: "list", data: [{ id: STUB_MODEL, object: "model", owned_by: "cusp-bench", context_length: 32768 }] });
    if (req.method === "GET" && req.url === "/metrics") return void res.writeHead(200, { "content-type": "text/plain" }).end(this.metrics());
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return json(404, { error: { message: "not found" } });

    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw) as { messages: { content?: unknown }[]; max_tokens?: number };
    const prompt = body.messages.map((m) => String(m.content ?? "")).join("\n");
    if (fraction(`fail|${prompt}`) < this.o.failRate) return json(500, { error: { message: "stub engine: simulated failure" } });
    let gone = false;
    res.on("close", () => (gone = true));
    if (fraction(`hang|${prompt}`) < this.o.hangRate) return;

    const t0 = performance.now();
    await this.slot();
    const promptTokens = stubTokens(prompt);
    let live = 0;
    try {
      const queueMs = performance.now() - t0;
      const blocks = this.blocks(promptTokens);
      let cached = 0;
      let promptMs = 0;
      const turn = this.prefill.then(async () => {
        if (gone) return;
        const p0 = performance.now();
        cached = this.lookup(blocks, promptTokens.length);
        await sleep(((promptTokens.length - cached) * 1000) / this.o.prefillTps);
        this.store(blocks);
        promptMs = performance.now() - p0;
      });
      this.prefill = turn;
      await turn;
      if (gone) return;
      this.counters.queries += promptTokens.length;
      this.counters.hits += cached;
      live = promptTokens.length;
      this.liveTokens += live;

      const words = stubTokens(this.answer(body.messages));
      const max = Math.max(1, body.max_tokens ?? 64);
      const out = words.slice(0, max);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const base = { id: "chatcmpl-stub", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: STUB_MODEL };
      const send = (v: unknown) => res.write(`data: ${JSON.stringify(v)}\n\n`);
      const d0 = performance.now();
      let due = d0;
      for (const [i, w] of out.entries()) {
        if (gone) return;
        send({ ...base, choices: [{ index: 0, delta: { ...(i ? {} : { role: "assistant" }), content: w } }] });
        if (i === out.length - 1) break;
        due += this.o.gapMs * (1 + this.o.gapSlope * (this.active - 1));
        await sleep(due - performance.now());
      }
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: out.length < words.length ? "length" : "stop" }] });
      send({
        ...base,
        choices: [],
        usage: { prompt_tokens: promptTokens.length, completion_tokens: out.length, total_tokens: promptTokens.length + out.length, prompt_tokens_details: { cached_tokens: cached } },
        // llama.cpp's field names; queue_ms is the stub's own.
        timings: { queue_ms: queueMs, cache_n: cached, prompt_n: promptTokens.length - cached, prompt_ms: promptMs, predicted_n: out.length, predicted_ms: performance.now() - d0 },
      });
      res.end("data: [DONE]\n\n");
    } finally {
      this.liveTokens -= live;
      this.releaseSlot();
    }
  }
}
