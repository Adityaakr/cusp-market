/** Every engine adapter: detection, model listing, catalogue mapping, and serving its stream format into a receipt the gateway accepts. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ErrorFrame, NodeToGatewayFrame } from "@cusp/sdk/node-protocol";
import { requestHashV1, verifyReceiptV1, type HashedRequest, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { StreamAssembler } from "../../api/src/chat/assemble";
import { autoMatch, matchModels } from "../src/catalog";
import type { ServedModel } from "../src/config";
import { probeEngine } from "../src/engines/adapters";
import { keepModelLoaded } from "../src/engines/adapters";
import type { EngineKind } from "../src/engines/types";
import { generateKey } from "../src/keys";
import { RequestServer } from "../src/serve";
import { FIXTURES, fixtureFetch } from "./fixtures/engines";
import { CATALOGUE } from "./fixtures/catalogue";

const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const QWEN8B_BF16 = "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e";
const URL_ = "http://127.0.0.1:9";

const TOOLS = [{ type: "function", function: { name: "get_weather", description: "Weather for a city", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } }];
const SCHEMA = { type: "json_schema", json_schema: { name: "colour", schema: { type: "object", properties: { colour: { type: "string" } }, required: ["colour"] } } };

function bodyFor(scenario: "text" | "tools" | "json"): HashedRequest {
  return {
    model: "qwen/qwen3-8b",
    messages: [{ role: "user", content: scenario === "tools" ? "Weather in Paris?" : scenario === "json" ? "A colour as JSON" : "Say hi in three words" }],
    tools: scenario === "tools" ? TOOLS : null,
    tool_choice: scenario === "tools" ? "auto" : null,
    response_format: scenario === "json" ? SCHEMA : null,
    max_tokens: 128,
    temperature: 0.6,
    top_p: 0.95,
    top_k: 20,
    seed: 77,
    stop: null,
  };
}

async function serveOnce(kind: EngineKind, engineModel: string, scenario: "text" | "tools" | "json") {
  const fx = FIXTURES[kind]!;
  const key = generateKey();
  const provider = generateKey().publicKey;
  const frames: NodeToGatewayFrame[] = [];
  const sent: Record<string, unknown>[] = [];
  const model: ServedModel = { id: "qwen/qwen3-8b", manifestRoot: QWEN8B_Q4, quantization: "int4", kvCacheDtype: null, contextLength: 8192, maxOutput: 4096, supports: { tools: true, json: true, reasoning: true, logprobs: false }, engineModel, repo: null, commit: null, file: null, source: "operator", weightsChecked: null };
  const server = new RequestServer({ config: { provider, engine: { kind, url: URL_, version: fx.version }, gpuClass: null, capacity: 2, models: [model] }, receiptKey: key, send: (f) => frames.push(f), fetch: fixtureFetch(fx, () => scenario, sent) });
  const hashed = bodyFor(scenario);
  await server.handle({ t: "req", id: `r-${kind}-${scenario}`, body: { ...hashed, stream: true, stream_options: { include_usage: true } }, deadlineMs: 5000, offerVersion: 2 });
  const gw = new StreamAssembler();
  for (const f of frames) if (f.t === "chunks") for (const raw of f.data) gw.push(JSON.parse(raw));
  const done = frames.find((f) => f.t === "done") as { receipt: SignedReceiptV1 } | undefined;
  const error = frames.find((f) => f.t === "error") as ErrorFrame | undefined;
  return { frames, sent: sent[0]!, gw, done, error, key, provider, hashed };
}

for (const kind of Object.keys(FIXTURES) as EngineKind[]) {
  const fx = FIXTURES[kind]!;

  test(`${kind}: detected, with its version and models`, async () => {
    const f = fixtureFetch(fx, () => "text");
    const auto = await probeEngine(URL_, undefined, f);
    assert.ok(auto);
    // mlx_lm.server answers only /v1/models, so without --engine mlx it is a generic OpenAI-compatible engine.
    assert.equal(auto.kind, kind === "mlx" ? "openai-compatible" : kind);
    const named = await probeEngine(URL_, kind, f);
    assert.equal(named?.kind, kind);
    assert.equal(named?.version, fx.version);
    assert.deepEqual(named?.models.map((m) => m.name), fx.models);
  });

  for (const scenario of ["text", "tools", "json"] as const) {
    test(`${kind}: ${scenario} stream served into a receipt the gateway accepts`, async () => {
      const r = await serveOnce(kind, fx.models[0]!, scenario);
      assert.equal(r.error, undefined, JSON.stringify(r.error));
      assert.ok(r.done, "done frame");
      const v = verifyReceiptV1(r.done.receipt, { registeredSigners: [r.key.publicKey], provider: r.provider, requestId: `r-${kind}-${scenario}`, model: "qwen/qwen3-8b", manifestRoot: QWEN8B_Q4, requestHash: requestHashV1(r.hashed), response: r.gw.assembled() });
      assert.ok(v.ok, JSON.stringify(v.checks.filter((c) => !c.ok)));
      const rc = r.done.receipt.receipt;
      const usage = (fx.streams[scenario].find((c) => (c as { usage?: unknown }).usage) as { usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } | null } }).usage;
      assert.equal(rc.promptTokens, usage.prompt_tokens, "the engine's own prompt count");
      assert.equal(rc.completionTokens, usage.completion_tokens, "the engine's own completion count");
      assert.equal(rc.cachedTokens, usage.prompt_tokens_details?.cached_tokens ?? 0);
      assert.equal(rc.engine, kind);
      assert.equal(rc.engineVersion, fx.version);
      assert.equal(rc.offerVersion, 2);
      // Pass-through: what decides the output reaches the engine unchanged.
      assert.equal(r.sent.model, fx.models[0]);
      for (const k of ["messages", "max_tokens", "temperature", "top_p", "top_k", "seed"] as const) assert.deepEqual(r.sent[k], r.hashed[k], k);
      if (scenario === "tools") {
        assert.deepEqual(r.sent.tools, TOOLS);
        assert.equal(r.sent.tool_choice, "auto");
        assert.equal(rc.finishReason, "tool_calls");
        const calls = r.gw.assembled().tool_calls as { function: { name: string; arguments: string } }[];
        assert.equal(calls.length, 1);
        assert.equal(calls[0]!.function.name, "get_weather");
        assert.deepEqual(JSON.parse(calls[0]!.function.arguments), { city: "Paris" });
      } else assert.equal("tools" in r.sent, false);
      if (scenario === "json") {
        assert.deepEqual(r.sent.response_format, SCHEMA);
        assert.equal(JSON.parse(r.gw.assembled().content!).colour, "blue");
      }
      // The node relays chunks byte for byte.
      const relayed = r.frames.flatMap((f) => (f.t === "chunks" ? f.data : []));
      assert.deepEqual(relayed, fx.streams[scenario].map((c) => JSON.stringify(c)));
    });
  }
}

test("a model the engine does not have is a retryable node fault, not a request error", async () => {
  const r = await serveOnce("ollama", "qwen3:14b", "text");
  assert.equal(r.done, undefined);
  assert.equal(r.error?.code, "model_not_loaded");
  assert.equal(r.error?.retryable, true);
});

test("catalogue mapping per engine never passes a quantized build as full precision", async () => {
  const probe = async (k: EngineKind) => (await probeEngine(URL_, k, fixtureFetch(FIXTURES[k]!, () => "text")))!;
  const lc = await probe("llama.cpp");
  assert.equal(autoMatch(CATALOGUE, lc.models[0]!)?.manifest.root, QWEN8B_Q4, "llama.cpp by weights file");
  const ol = await probe("ollama");
  assert.equal(autoMatch(CATALOGUE, ol.models[0]!), null, "Ollama library tags need --map");
  assert.equal(autoMatch(CATALOGUE, ol.models[1]!)?.manifest.root, QWEN8B_Q4, "Ollama hf.co name");
  assert.deepEqual(ol.models.map((m) => m.name), ["qwen3:8b", "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"], "Ollama cloud models (glm-5.2:cloud, gpt-oss:120b-cloud) are never served");
  assert.equal(ol.models[0]!.contextLength, 40960);
  assert.equal(ol.models[0]!.supportsTools, true);
  const vl = await probe("vllm");
  assert.equal(autoMatch(CATALOGUE, vl.models[0]!)?.manifest.root, QWEN8B_BF16, "vLLM by Hub repo");
  const sg = await probe("sglang");
  assert.equal(autoMatch(CATALOGUE, sg.models[0]!)?.manifest.root, QWEN8B_BF16, "SGLang by Hub repo");
  assert.equal(sg.slots, 48);
  const lm = await probe("lmstudio");
  assert.equal(lm.models.length, 1, "embedding models are not listed");
  assert.equal(autoMatch(CATALOGUE, lm.models[0]!), null, "LM Studio's Q4_K_M qwen/qwen3-8b is not the bf16 manifest");
  const mapped = await matchModels(lm, { catalogue: CATALOGUE, maps: { "qwen/qwen3-8b": "qwen/qwen3-8b" } });
  assert.equal(mapped[0]!.model?.manifestRoot, QWEN8B_Q4, "--map picks the GGUF build by its quant label");
  assert.match(mapped[0]!.reason, /quant label/);
  const mx = await probe("mlx");
  assert.equal(autoMatch(CATALOGUE, mx.models[0]!), null, "no MLX build in the catalogue: pin it with --map hf:");
});

test("keepModelLoaded loads and pins an Ollama model, and is a no-op for engines that never unload", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response("{}");
  }) as unknown as typeof fetch;
  assert.equal(await keepModelLoaded("http://e/", "ollama", "qwen3:8b", 90_500, f), true);
  assert.deepEqual(calls, [{ url: "http://e/api/generate", body: { model: "qwen3:8b", keep_alive: "91s", stream: false } }]);
  assert.equal(await keepModelLoaded("http://e", "vllm", "m", 90_000, f), false);
  assert.equal(await keepModelLoaded("http://e", "ollama", "m", -1, f), false);
  assert.equal(calls.length, 1);
});
