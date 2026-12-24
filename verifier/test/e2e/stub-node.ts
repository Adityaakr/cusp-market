/**
 * A provider node that speaks the real node protocol (docs/spec.md section 5) to a real gateway, but answers from the
 * deterministic stub model (test/support/stub.ts), so the verifier's checks can run end to end with no model weights.
 * `inflate` pads the engine usage it reports; variant `substitute` serves another model under the listed manifest.
 */
import WebSocket from "ws";

import { makeHello, parseFrame, type GatewayToNodeFrame, type NodeInfo, type RequestFrame } from "@cusp/sdk/node-protocol";
import { publicKeyOf, randomNonceHex, requestHashV1, responseHashV1, signReceiptV1, type Ed25519Seed, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import { stubGenerate, stubUsage, type Variant } from "../support/stub";

export interface StubNodeOptions {
  gateway: string;
  key: Ed25519Seed;
  provider: string;
  model: string;
  manifestRoot: string;
  variant: Variant;
  inflate?: number;
  tokenizer: PinnedTokenizer;
  capacity?: number;
}

export function startStubNode(o: StubNodeOptions): { welcomed: Promise<string>; close(): void } {
  const signer = publicKeyOf(o.key);
  const ws = new WebSocket(`${o.gateway.replace(/\/$/, "")}/v1/node/connect?signer=${signer}`, "cusp-node.v1");
  const info: NodeInfo = { version: "verifier-stub-0.1", engine: "llama.cpp", engineVersion: "stub", gpuClass: "stub", capacity: o.capacity ?? 4, models: [{ id: o.model, manifestRoot: o.manifestRoot, quantization: "int4", kvCacheDtype: null, contextLength: 32768, maxOutput: 16384, supports: { tools: false, json: false, reasoning: false, logprobs: false } }] };
  let ping: ReturnType<typeof setInterval> | null = null;
  let resolve!: (s: string) => void;
  const welcomed = new Promise<string>((r) => (resolve = r));
  const send = (f: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(f));
  ws.on("open", () => send(makeHello(o.key, o.provider, info)));
  ws.on("close", () => ping && clearInterval(ping));
  ws.on("message", (raw) => {
    const f = parseFrame<GatewayToNodeFrame>(raw.toString());
    if (!f) return;
    if (f.t === "welcome") {
      ping = setInterval(() => send({ t: "ping", ts: Date.now() }), f.heartbeatMs);
      resolve(f.status);
    } else if (f.t === "req") serve(f);
  });

  function serve(f: RequestFrame) {
    const b = f.body as Record<string, unknown> & { messages: unknown[] };
    const started = Date.now();
    const out = stubGenerate(o.variant, b.messages, Number(b.max_tokens ?? 256));
    const u = stubUsage(o.tokenizer, b.messages, out);
    const inf = (n: number) => (o.inflate ? Math.ceil(n * (1 + o.inflate)) : n);
    const chunks = [JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant" } }] }), ...out.words.map((w, i) => JSON.stringify({ choices: [{ index: 0, delta: { content: (i ? " " : "") + w } }] })), JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: out.finish }] })];
    const usage = { prompt_tokens: inf(u.prompt), completion_tokens: inf(u.completion), total_tokens: inf(u.prompt) + inf(u.completion) };
    chunks.push(JSON.stringify({ choices: [], usage }));
    for (let i = 0; i < chunks.length; i += 16) send({ t: "chunks", id: f.id, data: chunks.slice(i, i + 16) });
    const receipt: ReceiptV1 = {
      v: 1, requestId: f.id, provider: o.provider, signer, model: o.model, manifestRoot: o.manifestRoot, quantization: "int4", kvCacheDtype: null, engine: info.engine, engineVersion: "stub", gpuClass: "stub",
      servedVia: "self", upstream: null, sampling: { temperature: (b.temperature as number) ?? null, top_p: (b.top_p as number) ?? null, top_k: (b.top_k as number) ?? null, max_tokens: (b.max_tokens as number) ?? null, seed: (b.seed as number) ?? null },
      requestHash: requestHashV1(b as never), responseHash: responseHashV1({ content: out.words.join(" "), reasoning: null, tool_calls: null, finish_reason: out.finish }),
      promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens, cachedTokens: 0, reasoningTokens: 0, finishReason: out.finish,
      ttftMs: 5, latencyMs: Date.now() - started + 5, servedAt: Date.now(), offerVersion: f.offerVersion, nonce: randomNonceHex(),
    };
    send({ t: "done", id: f.id, receipt: signReceiptV1(o.key, receipt) });
  }

  return { welcomed, close: () => ws.close() };
}
