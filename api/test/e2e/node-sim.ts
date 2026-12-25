/**
 * A minimal provider node for gateway tests and for running CUSP's house node until `@cusp/node` ships (lane N1).
 * It speaks the real protocol (docs/spec.md section 5): dials out, sends a signed hello, serves `req` frames from an
 * OpenAI-compatible engine (or a deterministic stub), and signs receipt v1 with the engine's own usage.
 *
 *   tsx test/e2e/node-sim.ts --gateway ws://127.0.0.1:8787 --key node.json --provider <pubkey> \
 *     --engine http://127.0.0.1:8080 --model qwen/qwen3-8b=qwen3-8b@<manifestRoot>:int4
 */
import { readFileSync } from "node:fs";

import WebSocket from "ws";

import { makeHello, parseFrame, type GatewayToNodeFrame, type NodeInfo, type NodeModel, type NodePhase, type RequestFrame } from "@cusp/sdk/node-protocol";
import { publicKeyOf, randomNonceHex, requestHashV1, responseHashV1, seedFromSecretKey, signReceiptV1, type Ed25519Seed, type ReceiptV1 } from "@cusp/sdk/receipt-v1";

import { StreamAssembler } from "../../src/chat/assemble";

export interface SimModel {
  id: string;
  engineModel: string;
  manifestRoot: string;
  quantization: string;
  /** Announce it as a community model. */
  community?: NodeModel["community"];
}

export interface SimOptions {
  gateway: string;
  key: Ed25519Seed;
  provider: string;
  /** OpenAI-compatible base URL (llama-server, vLLM, Ollama `/v1`), or "stub". */
  engine: string;
  models: SimModel[];
  engineName?: string;
  gpuClass?: string | null;
  capacity?: number;
  /** Test hooks: corrupt receipts to exercise the gateway's checks. */
  tamper?: "none" | "usage" | "model" | "response";
  /** Phase announced in `hello`; change it later with `setPhase`. */
  phase?: NodePhase;
  coldStartMs?: number;
  log?: (s: string) => void;
  onClose?: (code: number) => void;
}

export interface SimNode {
  close(): void;
  welcomed: Promise<{ status: string; gateway: string }>;
  served: () => number;
  setPhase: (p: NodePhase) => void;
  /** Answer every request with an engine error before the first token (retryable on another node). */
  setBroken: (broken: boolean) => void;
  /** Accept every request and never answer it, as a hung engine does. */
  setHung: (hung: boolean) => void;
  /** Models the gateway asked this node to keep loaded. */
  warmed: string[];
}

function stubStream(body: Record<string, unknown>): { chunks: Record<string, unknown>[] } {
  const messages = body.messages as { content?: string }[];
  const last = String(messages[messages.length - 1]?.content ?? "");
  const words = `echo: ${last}`.split(" ");
  const maxTokens = Number(body.max_tokens ?? 64);
  const out = words.slice(0, Math.max(1, Math.min(words.length, maxTokens)));
  const chunks: Record<string, unknown>[] = [{ choices: [{ index: 0, delta: { role: "assistant" } }] }];
  out.forEach((w, i) => chunks.push({ choices: [{ index: 0, delta: { content: (i ? " " : "") + w } }] }));
  chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: out.length < words.length ? "length" : "stop" }] });
  chunks.push({ choices: [], usage: { prompt_tokens: 5 + Math.ceil(last.length / 4), completion_tokens: out.length, total_tokens: 5 + Math.ceil(last.length / 4) + out.length } });
  return { chunks };
}

async function* engineStream(engine: string, body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<Record<string, unknown>> {
  if (engine === "stub") {
    for (const c of stubStream(body).chunks) yield c;
    return;
  }
  const res = await fetch(`${engine.replace(/\/$/, "")}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) throw new Error(`engine HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const reader = res.body.getReader();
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
        yield JSON.parse(data) as Record<string, unknown>;
      } catch {
        /* skip keep-alives */
      }
    }
  }
}

export function startSimNode(o: SimOptions): SimNode {
  const log = o.log ?? (() => undefined);
  const signer = publicKeyOf(o.key);
  const url = `${o.gateway.replace(/\/$/, "")}/v1/node/connect?signer=${signer}`;
  const ws = new WebSocket(url, "cusp-node.v1");
  const inflight = new Map<string, AbortController>();
  let served = 0;
  let broken = false;
  let hung = false;
  let resolveWelcome!: (v: { status: string; gateway: string }) => void;
  const welcomed = new Promise<{ status: string; gateway: string }>((r) => (resolveWelcome = r));
  const models: NodeModel[] = o.models.map((m) => ({ id: m.id, manifestRoot: m.manifestRoot, quantization: m.quantization, kvCacheDtype: null, contextLength: 32768, maxOutput: 16384, supports: { tools: true, json: true, reasoning: true, logprobs: false }, ...(m.community ? { community: m.community } : {}) }));
  const info: NodeInfo = { version: "sim-0.1.0", engine: o.engineName ?? (o.engine === "stub" ? "upstream" : "llama.cpp"), engineVersion: null, gpuClass: o.gpuClass ?? null, capacity: o.capacity ?? 2, models };
  const since = Date.now();
  const inPhase = (phase: NodePhase) => ({ models: phase === "ready" ? models : [], load: { phase, since, coldStartMs: o.coldStartMs ?? null, pending: phase === "loading" ? models : [] } });
  if (o.phase) Object.assign(info, inPhase(o.phase));
  const warmed: string[] = [];
  let ping: ReturnType<typeof setInterval> | null = null;

  const send = (f: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(f));

  ws.on("open", () => send(makeHello(o.key, o.provider, info)));
  ws.on("close", (code, reason) => {
    log(`closed ${code} ${reason}`);
    if (ping) clearInterval(ping);
    for (const ac of inflight.values()) ac.abort();
    o.onClose?.(code);
  });
  ws.on("error", (e) => log(`ws error ${e.message}`));
  ws.on("message", (raw) => {
    const f = parseFrame<GatewayToNodeFrame>(raw.toString());
    if (!f) return;
    if (f.t === "welcome") {
      log(`welcome status=${f.status}`);
      ping = setInterval(() => send({ t: "ping", ts: Date.now() }), f.heartbeatMs);
      resolveWelcome({ status: f.status, gateway: f.gateway });
    } else if (f.t === "req") void serve(f);
    else if (f.t === "warm") warmed.push(f.model);
    else if (f.t === "cancel") inflight.get(f.id)?.abort();
  });

  async function serve(f: RequestFrame): Promise<void> {
    const model = o.models.find((m) => m.id === f.body.model);
    if (!model) return void send({ t: "error", id: f.id, status: 404, code: "model_not_served", message: "not served here", retryable: true });
    if (broken) return void send({ t: "error", id: f.id, status: 502, code: "engine_error", message: "the engine is down", retryable: true });
    if (hung) return;
    const ac = new AbortController();
    inflight.set(f.id, ac);
    const started = Date.now();
    let ttft = 0;
    let lastAt = 0;
    const asm = new StreamAssembler();
    let batch: string[] = [];
    let lastFlush = Date.now();
    const flush = () => {
      if (batch.length) send({ t: "chunks", id: f.id, data: batch });
      batch = [];
      lastFlush = Date.now();
    };
    try {
      for await (const chunk of engineStream(o.engine, { ...f.body, model: model.engineModel }, ac.signal)) {
        if (asm.push(chunk)) {
          lastAt = Date.now();
          if (!ttft) ttft = Math.max(1, lastAt - started);
        }
        batch.push(JSON.stringify(chunk));
        if (batch.length >= 16 || Date.now() - lastFlush > 50) flush();
      }
      flush();
      const u = asm.usage ?? {};
      const b = f.body as Record<string, unknown>;
      const receipt: ReceiptV1 = {
        v: 1,
        requestId: f.id,
        provider: o.provider,
        signer,
        model: o.tamper === "model" ? "qwen/qwen3-4b" : model.id,
        manifestRoot: model.manifestRoot,
        quantization: model.quantization,
        kvCacheDtype: null,
        engine: info.engine,
        engineVersion: null,
        gpuClass: info.gpuClass,
        servedVia: "self",
        upstream: null,
        sampling: { temperature: (b.temperature as number) ?? null, top_p: (b.top_p as number) ?? null, top_k: (b.top_k as number) ?? null, max_tokens: (b.max_tokens as number) ?? null, seed: (b.seed as number) ?? null },
        requestHash: requestHashV1(b as never),
        responseHash: o.tamper === "response" ? responseHashV1({ content: "x", finish_reason: "stop" }) : responseHashV1(asm.assembled()),
        promptTokens: u.prompt_tokens ?? 0,
        completionTokens: (u.completion_tokens ?? 0) + (o.tamper === "usage" ? 50 : 0),
        cachedTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
        reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
        finishReason: asm.finishReason,
        ttftMs: ttft,
        latencyMs: Date.now() - started,
        // Signed timing, as @cusp/node signs it: received, first and last token, by this machine's clock.
        timing: { receivedAt: started, firstTokenAt: ttft ? started + ttft : null, lastTokenAt: ttft ? Math.max(lastAt, started + ttft) : null },
        servedAt: Date.now(),
        offerVersion: f.offerVersion,
        nonce: randomNonceHex(),
      };
      send({ t: "done", id: f.id, receipt: signReceiptV1(o.key, receipt) });
      served++;
    } catch (e) {
      send({ t: "error", id: f.id, status: 502, code: ac.signal.aborted ? "cancelled" : "engine_error", message: String((e as Error).message ?? e).slice(0, 300), retryable: asm.chunks === 0 });
    } finally {
      inflight.delete(f.id);
    }
  }

  return { close: () => ws.close(), welcomed, served: () => served, warmed, setBroken: (b) => void (broken = b), setHung: (h) => void (hung = h), setPhase: (p) => void send({ t: "status", inflight: inflight.size, capacity: info.capacity, ...inPhase(p) }) };
}

function parseModel(spec: string): SimModel {
  // id=engineModel@manifestRoot:quantization
  const m = /^([^=]+)=([^@]+)@([0-9a-f]{64}):(\w+)$/.exec(spec);
  if (!m) throw new Error(`bad --model ${spec}`);
  return { id: m[1]!, engineModel: m[2]!, manifestRoot: m[3]!, quantization: m[4]! };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const get = (k: string) => {
    const i = args.indexOf(`--${k}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const all = (k: string) => args.flatMap((a, i) => (a === `--${k}` ? [args[i + 1]!] : []));
  const key = seedFromSecretKey(JSON.parse(readFileSync(get("key")!, "utf8")) as number[]);
  // Stay connected: reconnect with capped exponential backoff, reset once a session lasts a minute.
  let backoff = 1_000;
  const run = () => {
    const started = Date.now();
    const node = startSimNode({
      gateway: get("gateway")!,
      key,
      provider: get("provider")!,
      engine: get("engine") ?? "stub",
      models: all("model").map(parseModel),
      gpuClass: get("gpu") ?? null,
      capacity: Number(get("capacity") ?? 2),
      log: (s) => console.log(new Date().toISOString(), s),
      onClose: () => {
        backoff = Date.now() - started > 60_000 ? 1_000 : Math.min(backoff * 2, 60_000);
        console.log(new Date().toISOString(), `reconnecting in ${backoff} ms`);
        setTimeout(run, backoff);
      },
    });
    void node.welcomed.then((w) => console.log(new Date().toISOString(), `connected: status=${w.status} gateway=${w.gateway}`));
  };
  run();
}
