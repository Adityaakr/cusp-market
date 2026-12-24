import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ed25519 } from "@noble/curves/ed25519";

import { makeHello, verifyHello } from "@cusp/sdk/node-protocol";
import { requestHashV1, responseHashV1, verifyReceiptV1 } from "@cusp/sdk/receipt-v1";

import { StreamAssembler } from "../../api/src/chat/assemble";
import { parseArgs } from "../src/args";
import { Assembler } from "../src/assemble";
import { ChunkBatcher } from "../src/batcher";
import { estimateCapacity } from "../src/capacity";
import { autoMatch, cuspIdFromRepo, ggufLabel, matchModels } from "../src/catalog";
import { CATALOGUE } from "./fixtures/catalogue";
import { announcedModels, connectUrl, secureApi, type ServedModel } from "../src/config";
import { engineBody, hfFromOllamaName, textOnly } from "../src/engines/adapters";
import { gpuClassOf } from "../src/hardware";
import { generateKey, loadOrCreateKey, readKeyFile, writeKeyFile } from "../src/keys";
import { signedReceipt } from "../src/receipt";
import { utcDay, verifyVoucher, voucherPayload, VoucherStore } from "../src/vouchers";

const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const QWEN8B_BF16 = "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e";


const STREAMS: Record<string, unknown[]> = {
  content: [
    { choices: [{ index: 0, delta: { role: "assistant", content: null } }] },
    { choices: [{ index: 0, delta: { reasoning_content: "let me think" } }] },
    { choices: [{ index: 0, delta: { content: "Hello" } }] },
    { choices: [{ index: 0, delta: { content: " world" } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } },
  ],
  tools: [
    { choices: [{ index: 0, delta: { role: "assistant" } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "b", type: "function", function: { name: "two", arguments: "" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "a", type: "function", function: { name: "one", arguments: '{"x"' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }, { index: 1, function: { arguments: "{}" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35, completion_tokens_details: { reasoning_tokens: 0 } } },
  ],
  reasoningAlias: [{ choices: [{ index: 0, delta: { reasoning: "r1" } }] }, { choices: [{ index: 0, delta: { reasoning: "r2" }, finish_reason: "length" }] }],
  empty: [{ choices: [{ index: 0, delta: { role: "assistant" } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }],
};

test("the node's assembler matches the gateway's on every recorded stream", () => {
  for (const [name, chunks] of Object.entries(STREAMS)) {
    const a = new Assembler();
    const g = new StreamAssembler();
    for (const c of chunks) assert.equal(a.push(c), g.push(c), `${name}: output flag`);
    assert.deepEqual(a.assembled(), g.assembled(), name);
    assert.equal(responseHashV1(a.assembled()), responseHashV1(g.assembled()), name);
    assert.deepEqual(a.usage, g.usage, name);
    assert.equal(a.empty(), g.empty(), name);
  }
});

test("batcher flushes at 16 chunks and after 50 ms", async () => {
  const out: string[][] = [];
  const b = new ChunkBatcher((d) => out.push(d));
  for (let i = 0; i < 20; i++) b.push(String(i));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.length, 16);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(out.length, 2);
  assert.deepEqual(out[1], ["16", "17", "18", "19"]);
  b.push("x");
  b.discard();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(out.length, 2, "discarded chunks are never sent");
});

test("batcher sends the first output at once, whatever opens the stream, and batches the rest", async () => {
  const chunk = (delta: unknown) => JSON.stringify({ choices: [{ index: 0, delta }] });
  const role = chunk({ role: "assistant", content: "" });
  for (const first of [chunk({ content: "Hi" }), chunk({ reasoning_content: "Hm" }), chunk({ tool_calls: [{ index: 0, id: "c1", function: { name: "f", arguments: "" } }] })]) {
    const out: string[][] = [];
    const b = new ChunkBatcher((d) => out.push(d));
    b.push(role);
    assert.equal(out.length, 0, "a chunk that only names the role waits");
    b.push(first);
    assert.deepEqual(out, [[role, first]]);
    b.push(chunk({ content: "a" }));
    b.push(chunk({ content: "b" }));
    assert.equal(out.length, 1, "later chunks are batched");
    b.flush();
    assert.equal(out[1]!.length, 2);
  }
});

test("keys use the Solana file format with mode 0600 and round-trip", () => {
  const dir = mkdtempSync(join(tmpdir(), "cusp-node-keys-"));
  const p = join(dir, "sub", "k.json");
  const a = loadOrCreateKey(p);
  assert.equal(a.created, true);
  assert.equal(statSync(p).mode & 0o777, 0o600);
  const b = loadOrCreateKey(p);
  assert.equal(b.created, false);
  assert.equal(b.key.publicKey, a.key.publicKey);
  const raw = JSON.parse(readFileSync(p, "utf8")) as number[];
  assert.equal(raw.length, 64);
  writeFileSync(p, JSON.stringify([...raw.slice(0, 32), ...new Array(32).fill(1)]));
  assert.throws(() => readKeyFile(p), /does not match/);
});

test("signed receipts verify, with the engine's usage and the gateway's seed", () => {
  const key = generateKey();
  const provider = generateKey().publicKey;
  const model: ServedModel = { id: "qwen/qwen3-8b", manifestRoot: QWEN8B_Q4, quantization: "int4", kvCacheDtype: null, contextLength: 8192, maxOutput: 4096, supports: { tools: true, json: true, reasoning: true, logprobs: false }, engineModel: "qwen3-8b", repo: null, commit: null, file: null, source: "catalogue", weightsChecked: null };
  const body = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }], tools: null, tool_choice: null, response_format: null, max_tokens: 64, temperature: 0.7, top_p: null, top_k: null, seed: 42, stop: null, stream: true, stream_options: { include_usage: true } };
  const response = { content: "hello", reasoning: null, tool_calls: null, finish_reason: "stop" };
  const s = signedReceipt(key, { requestId: "r1", provider, signer: key.publicKey, model, engine: "llama.cpp", engineVersion: "b1", gpuClass: "apple-m4-pro-24gb", body, response, usage: { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } }, ttftMs: 10.4, latencyMs: 99.6, servedAt: 1, offerVersion: 3 });
  assert.equal(s.receipt.sampling.seed, 42);
  assert.equal(s.receipt.sampling.max_tokens, 64);
  assert.equal(s.receipt.cachedTokens, 2);
  assert.equal(s.receipt.offerVersion, 3);
  assert.equal(s.receipt.ttftMs, 10);
  const { stream: _s, stream_options: _o, ...hashed } = body;
  const v = verifyReceiptV1(s, { registeredSigners: [key.publicKey], provider, requestId: "r1", model: model.id, manifestRoot: QWEN8B_Q4, requestHash: requestHashV1(hashed), response });
  assert.ok(v.ok, JSON.stringify(v.checks.filter((c) => !c.ok)));
});

test("hello frames from the node's keys pass the gateway's check", () => {
  const key = generateKey();
  const h = makeHello(key, generateKey().publicKey, { version: "0.1.0", engine: "llama.cpp", engineVersion: null, gpuClass: null, capacity: 2, models: [] });
  assert.deepEqual(verifyHello(h), { ok: true });
  assert.equal(connectUrl("https://api.example.com/", key.publicKey), `wss://api.example.com/v1/node/connect?signer=${key.publicKey}`);
  assert.equal(connectUrl("http://127.0.0.1:8787", "abc"), "ws://127.0.0.1:8787/v1/node/connect?signer=abc");
});

test("vouchers: gateway signature, monotonic cumulative, earned today", () => {
  const gw = generateKey();
  const channel = generateKey().publicKey;
  const sign = (cum: bigint, key = gw) => ({ t: "voucher" as const, channel, cumulative: cum.toString(), expiresAt: "0", signer: key.publicKey, signature: Buffer.from(ed25519.sign(voucherPayload(channel, cum, 0n), key.seed)).toString("hex") });
  assert.equal(voucherPayload(channel, 1n, 0n).length, 50);
  assert.ok(verifyVoucher(sign(5n)));
  const store = new VoucherStore(null);
  const day1 = Date.parse("2026-12-24T10:00:00Z");
  assert.equal(store.accept(sign(100n), gw.publicKey, day1), null);
  assert.equal(store.accept(sign(250n), gw.publicKey, day1), null);
  assert.equal(store.earnedToday(day1), 250n);
  assert.match(store.accept(sign(200n), gw.publicKey, day1)!, /backwards/);
  const other = generateKey();
  assert.match(store.accept(sign(300n, other), gw.publicKey, day1)!, /not signed by the gateway/);
  const bad = { ...sign(300n), cumulative: "301" };
  assert.match(store.accept(bad, gw.publicKey, day1)!, /bad voucher signature/);
  const day2 = Date.parse("2026-12-25T01:00:00Z");
  assert.equal(store.accept(sign(400n), gw.publicKey, day2), null);
  assert.equal(store.earnedToday(day2), 150n, "today counts from yesterday's last cumulative");
  assert.equal(store.unsettled(), 400n);
  store.markSettled(channel, "250");
  assert.equal(store.unsettled(), 150n);
  assert.equal(utcDay(day2), "2026-12-25");
});

test("catalogue matching by weights file, hub repo, Ollama hf.co name and operator map", async () => {
  const q4 = autoMatch(CATALOGUE, { name: "qwen3-8b", path: "/x/Qwen3-8B-Q4_K_M.gguf", repo: null, contextLength: 4096, quantization: null, supportsTools: true });
  assert.equal(q4?.manifest.root, QWEN8B_Q4);
  const vllm = autoMatch(CATALOGUE, { name: "Qwen/Qwen3-8B", path: null, repo: "Qwen/Qwen3-8B", contextLength: 32768, quantization: null, supportsTools: null });
  assert.equal(vllm?.manifest.root, QWEN8B_BF16);
  assert.equal(hfFromOllamaName("hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"), "Qwen/Qwen3-8B-GGUF");
  assert.equal(hfFromOllamaName("qwen3:8b"), null);
  const ollama = autoMatch(CATALOGUE, { name: "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", path: null, repo: "Qwen/Qwen3-8B-GGUF", contextLength: null, quantization: "Q4_K_M", supportsTools: true });
  assert.equal(ollama?.manifest.root, QWEN8B_Q4);
  assert.equal(autoMatch(CATALOGUE, { name: "Qwen3-8B-Q3_K_M", path: "/x/qwen3-8b-Q3_K_M.gguf", repo: null, contextLength: null, quantization: null, supportsTools: null }), null, "a substitute quant does not match");
  assert.equal(ggufLabel("Qwen3-8B-Q4_K_M.gguf"), "Q4_K_M");
  assert.equal(ggufLabel("model-IQ3_XS.gguf"), "IQ3_XS");
  assert.equal(cuspIdFromRepo("Qwen/Qwen3-8B-GGUF"), "qwen/qwen3-8b");

  const probe = { kind: "ollama" as const, url: "http://x", version: "0.6.0", slots: null, models: [
    { name: "qwen3:8b", path: null, repo: null, contextLength: 40960, quantization: "Q4_K_M", supportsTools: true },
    { name: "llama3:8b", path: null, repo: null, contextLength: 8192, quantization: "Q4_0", supportsTools: false },
    { name: "mystery", path: null, repo: null, contextLength: null, quantization: null, supportsTools: null },
  ] };
  const r = await matchModels(probe, { catalogue: CATALOGUE, maps: { "qwen3:8b": "qwen/qwen3-8b", "llama3:8b": "meta/llama-3-8b" } });
  assert.equal(r[0]!.model?.manifestRoot, QWEN8B_Q4, "--map picks the build by quant label");
  assert.equal(r[0]!.model?.source, "operator");
  assert.equal(r[0]!.model?.contextLength, 32768, "context is capped at the catalogue's");
  assert.equal(r[1]!.model, null);
  assert.match(r[1]!.reason, /not in the gateway catalogue/);
  assert.equal(r[2]!.model, null);
  const pinned = await matchModels(probe, { catalogue: CATALOGUE, maps: { "qwen3:8b": `qwen/qwen3-8b@${QWEN8B_BF16}` } });
  assert.equal(pinned[0]!.model?.manifestRoot, QWEN8B_BF16);
  assert.deepEqual(Object.keys(announcedModels({ models: [r[0]!.model!] })[0]!).sort(), ["contextLength", "id", "kvCacheDtype", "manifestRoot", "maxOutput", "quantization", "supports"]);
});

test("engine body drops unset fields and forces stream usage", () => {
  const b = engineBody({ model: "qwen/qwen3-8b", messages: [], tools: null, stop: null, seed: 9, temperature: null, stream: true, stream_options: { include_usage: true } }, "qwen3-8b", "llama.cpp");
  assert.deepEqual(b, { model: "qwen3-8b", messages: [], seed: 9, stream: true, stream_options: { include_usage: true } });
});

test("args, gpu class and capacity", () => {
  const a = parseArgs(["init", "--api", "http://x", "--map", "a=b", "--map=c=d", "--force", "--capacity", "3"], ["force"]);
  assert.deepEqual(a._, ["init"]);
  assert.equal(a.get("api"), "http://x");
  assert.deepEqual(a.all("map"), ["a=b", "c=d"]);
  assert.ok(a.has("force"));
  assert.equal(a.num("capacity"), 3);
  assert.equal(gpuClassOf({ cpu: "Apple M4 Pro", ramGb: 24, gpus: [], unifiedMemory: true }), "apple-m4-pro-24gb");
  assert.equal(gpuClassOf({ cpu: "x", ramGb: 64, gpus: [{ name: "NVIDIA GeForce RTX 3090", vramGb: 24 }], unifiedMemory: false }), "rtx-3090-24gb");
  assert.equal(gpuClassOf({ cpu: "x", ramGb: 64, gpus: [{ name: "NVIDIA H100 80GB HBM3", vramGb: 79.6 }, { name: "NVIDIA H100 80GB HBM3", vramGb: 79.6 }], unifiedMemory: false }), "2x-h100-80gb-hbm3-80gb");
  assert.equal(estimateCapacity({ kind: "llama.cpp", slots: 4 }, { ramGb: 24, gpus: [] }).capacity, 4);
  assert.equal(estimateCapacity({ kind: "vllm", slots: null }, { ramGb: 64, gpus: [{ name: "h100", vramGb: 80 }] }).capacity, 32);
  assert.equal(estimateCapacity({ kind: "lmstudio", slots: null }, { ramGb: 16, gpus: [] }).capacity, 1);
});

test("voucher pull requests are signed exactly as sdk/src/request-auth.ts verifies them", async () => {
  const sdk = (await import("@cusp/sdk")) as unknown as { verifyRequestAuth: (h: string, req: object, now?: number) => { ok: boolean; reason?: string } };
  const { signRequest } = await import("../src/voucher-pull");
  const key = generateKey();
  const req = { method: "GET", path: "/v1/node/vouchers", owner: generateKey().publicKey, channel: null, body: "" };
  const header = signRequest(key, req, 1_800_000_000, "0123456789abcdef0123456789abcdef");
  const v = sdk.verifyRequestAuth(header, req, 1_800_000_010);
  assert.ok(v.ok, v.reason);
  assert.equal(sdk.verifyRequestAuth(header, { ...req, owner: key.publicKey }, 1_800_000_010).ok, false);
});

test("offer terms: prices in micro-USDC per 1M tokens, capability flags, quantization tier from the served build", async () => {
  const { offerSpec, usdcPerMillion } = await import("../src/register");
  const { ProviderTxBuilder } = await import("@cusp/sdk/provider-tx");
  assert.equal(usdcPerMillion("0.10"), 100_000n);
  assert.equal(usdcPerMillion("2"), 2_000_000n);
  assert.throws(() => usdcPerMillion("0.1234567"));
  assert.throws(() => usdcPerMillion("-1"));
  const m = { id: "qwen/qwen3-8b", manifestRoot: "ab".repeat(32), quantization: "int4", contextLength: 32768, maxOutput: 8192, supports: { tools: true, json: true, reasoning: true, logprobs: false } } as Parameters<typeof offerSpec>[0];
  const t = offerSpec(m, { priceIn: 100_000n, priceOut: 300_000n, priceCached: 50_000n });
  assert.deepEqual([t.model, t.manifestRoot, t.quantization, t.contextLength, t.maxOutput, t.priceIn], ["qwen/qwen3-8b", "ab".repeat(32), "int4", 32768, 8192, 100_000n]);
  const b = new ProviderTxBuilder("2BZC2geMwfhaRTVG2foMbDvj4SG2nuGyPvauFDbVrwE1");
  assert.equal(b.upsertOffer(t).data.at(-4), 15, "tools, JSON, reasoning and streaming");
  assert.throws(() => b.upsertOffer(offerSpec(m, { priceIn: 1n, priceOut: 1n, priceCached: 2n })), /cached-token price/);
});

test("ttft parts: prefill from the engine's prompt_ms, queue as the rest before the first decode step, absent without timings", async () => {
  const { ttftParts } = await import("../src/receipt");
  assert.deepEqual(ttftParts(900, null), {});
  assert.deepEqual(ttftParts(900, { predicted_ms: 10 }), {});
  assert.deepEqual(ttftParts(900, { prompt_ms: 191.286, predicted_per_token_ms: 50.002 }), { queueMs: 659, prefillMs: 191 });
  assert.deepEqual(ttftParts(100, { prompt_ms: 191.286, predicted_per_token_ms: 50 }), { queueMs: 0, prefillMs: 100 }, "never more than the ttft");
  assert.deepEqual(ttftParts(300, { prompt_ms: 120 }), { queueMs: 180, prefillMs: 120 });
});

test("engine stats: running, waiting and KV use from vLLM, SGLang and llama.cpp /metrics", async () => {
  const { parsePrometheus, statsFromMetrics } = await import("../src/engine-stats");
  const vllm = [
    "# HELP vllm:num_requests_running Number of requests in model execution batches.",
    "# TYPE vllm:num_requests_running gauge",
    'vllm:num_requests_running{engine="0",model_name="Qwen/Qwen3-8B"} 6.0',
    'vllm:num_requests_running{engine="1",model_name="Qwen/Qwen3-8B"} 2.0',
    'vllm:num_requests_waiting{engine="0",model_name="Qwen/Qwen3-8B"} 3.0',
    'vllm:kv_cache_usage_perc{engine="0",model_name="Qwen/Qwen3-8B"} 0.8125',
    'vllm:prompt_tokens_total{model_name="Qwen/Qwen3-8B"} 1.2e+06',
  ].join("\n");
  assert.equal(parsePrometheus(vllm).get("vllm:prompt_tokens_total"), 1_200_000);
  assert.deepEqual({ ...statsFromMetrics(vllm, 1)! }, { running: 8, waiting: 3, kvUsage: 0.8125, at: 1 });
  const sglang = 'sglang:num_running_reqs{model_name="qwen"} 4\nsglang:num_queue_reqs{model_name="qwen"} 0\nsglang:token_usage{model_name="qwen"} 0.31\n';
  assert.deepEqual({ ...statsFromMetrics(sglang, 1)! }, { running: 4, waiting: 0, kvUsage: 0.31, at: 1 });
  const llama = "llamacpp:requests_processing 2\nllamacpp:requests_deferred 1\n";
  assert.deepEqual({ ...statsFromMetrics(llama, 1)! }, { running: 2, waiting: 1, kvUsage: null, at: 1 });
  assert.equal(statsFromMetrics("# nothing here\nprocess_cpu_seconds_total 3\n"), null);
});

test("the gateway is reached over TLS; plain http only on this machine", () => {
  for (const ok of ["https://api.example.com", "http://127.0.0.1:8787", "http://localhost:8787/", "http://[::1]:8787", "http://host.docker.internal:8787"]) assert.equal(secureApi(ok), ok.replace(/\/$/, ""));
  for (const bad of ["http://api.example.com", "ws://api.example.com", "http://127.0.0.1.evil.example", "http://192.168.1.4:8787", "https://user:pw@api.example.com", "file:///etc/passwd", "api.example.com"]) assert.throws(() => connectUrl(bad, "abc"), bad);
});

test("a key file others can read is closed again, and an existing key is never overwritten", { skip: process.platform === "win32" }, () => {
  const path = join(mkdtempSync(join(tmpdir(), "cusp-key-")), "k.json");
  const key = generateKey();
  writeKeyFile(path, key);
  chmodSync(path, 0o644);
  assert.equal(readKeyFile(path).publicKey, key.publicKey);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.throws(() => writeKeyFile(path, generateKey()), /EEXIST/);
  assert.equal(readKeyFile(path).publicKey, key.publicKey);
});

test("only text messages reach the engine: a URL in a message part could be fetched from the operator's network", () => {
  const msg = (content: unknown) => textOnly({ messages: [{ role: "user", content }] });
  assert.ok(msg("hi") && msg(null) && msg([{ type: "text", text: "hi" }]));
  for (const part of [{ type: "image_url", image_url: { url: "http://169.254.169.254/" } }, { type: "input_audio", input_audio: {} }, { type: "text", text: 5 }, "x", null]) assert.ok(!msg([part]));
  assert.ok(!msg({ type: "image_url" }));
  assert.ok(!textOnly({ messages: "x" }));
});
