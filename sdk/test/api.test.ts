import assert from "node:assert/strict";
import { test } from "node:test";

import { CuspApi, CuspApiError, CuspCheckError, type ChatRequest } from "../src/api";
import { assembleChunks } from "../src/assemble";
import { countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, type ReceiptV1 } from "../src/receipt-v1";
import { answeringModel, checkChunks, checkCompletion, hashedRequestFor } from "../src/response";

const seed = (n: number) => ({ seed: new Uint8Array(32).fill(n) });
const node = seed(1);
const gateway = seed(2);
const provider = publicKeyOf(seed(3));
const MANIFEST = "ab".repeat(32);

interface FakeOpts {
  tamper?: "response" | "billed" | "request";
  gatewayKey?: typeof gateway;
  /** Answer with this model instead of the one asked for; `declare: false` hides the switch. */
  answerWith?: { model: string; declare: boolean };
}

/** A gateway in a function: answers like api/ does, with a node-signed receipt and a countersignature. */
function fakeGateway(opts: FakeOpts = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const f = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(url));
    seen.push({ url: String(url), init });
    if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "qwen/qwen3-8b", object: "model" }] });
    if (u.pathname === "/v1/account") {
      if (init.headers && (init.headers as Record<string, string>).authorization !== "Bearer cusp_sk_test") return Response.json({ error: { message: "missing or invalid API key", type: "authentication_error", code: "invalid_api_key" } }, { status: 401 });
      return Response.json({ account: "w", balance: { creditsMicro: "2000000" }, mode: "credits", cluster: "devnet" });
    }
    if (u.pathname !== "/v1/chat/completions") return Response.json({ error: { message: "no route", type: "not_found_error", code: "route_not_found" } }, { status: 404 });
    const body = JSON.parse(String(init.body)) as ChatRequest;
    const requestId = "01JTESTREQUEST0000000000000";
    const requested = body.model;
    if (opts.answerWith) body.model = opts.answerWith.model;
    const pieces = ["Hel", "lo", "!"];
    const gwSeed = 42;
    const hashed = { model: body.model, messages: body.messages, tools: body.tools ?? null, tool_choice: null, response_format: null, max_tokens: body.max_tokens ?? 512, temperature: body.temperature ?? null, top_p: null, top_k: null, seed: body.seed ?? gwSeed, stop: null };
    if (opts.tamper === "request") hashed.messages = [{ role: "user", content: "something else" }];
    const signedContent = opts.tamper === "response" ? "Goodbye" : pieces.join("");
    const receipt: ReceiptV1 = {
      v: 1, requestId, provider, signer: publicKeyOf(node), model: body.model, manifestRoot: MANIFEST, quantization: "int4", kvCacheDtype: null,
      engine: "llama.cpp", engineVersion: null, gpuClass: null, servedVia: "self", upstream: null,
      sampling: { temperature: hashed.temperature, top_p: null, top_k: null, max_tokens: hashed.max_tokens, seed: hashed.seed },
      requestHash: requestHashV1(hashed), responseHash: responseHashV1({ content: signedContent, finish_reason: "stop" }),
      promptTokens: 7, completionTokens: 3, cachedTokens: 0, reasoningTokens: 0, finishReason: "stop", ttftMs: 5, latencyMs: 9, servedAt: 1, offerVersion: 1, nonce: randomNonceHex(),
    };
    const signed = signReceiptV1(node, receipt);
    const cs = countersign(opts.gatewayKey ?? gateway, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro: "31", payer: "w", channel: null, cumulativeMicro: null });
    const cusp = { requestId, provider, model: body.model, manifestRoot: MANIFEST, tier: "signed", costMicro: opts.tamper === "billed" ? "99" : "31", receipt: signed, countersignature: cs, requested_model: opts.answerWith?.declare === false ? body.model : requested, fallback_reason: opts.answerWith?.declare ? `${requested} has no live provider right now` : null };
    const headers = { "cusp-request-id": requestId, "cusp-provider": provider, "cusp-tier": "signed", "cusp-cost-micro": "31" };
    if (!body.stream) {
      return Response.json({ id: `chatcmpl-${requestId}`, object: "chat.completion", created: 1, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: pieces.join("") }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 }, cusp }, { headers });
    }
    const chunk = (delta: object, finish: string | null = null) => ({ id: `chatcmpl-${requestId}`, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] });
    const frames = [chunk({ role: "assistant", content: pieces[0] }), chunk({ content: pieces[1] }), chunk({ content: pieces[2] }, "stop"), { id: `chatcmpl-${requestId}`, object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 }, cusp }];
    // Split the SSE text at awkward byte offsets, as a network would.
    const text = frames.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n";
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 37) c.enqueue(bytes.slice(i, i + 37));
        c.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", ...headers } });
  };
  return { f: f as typeof fetch, seen };
}

const req: ChatRequest = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }] };

test("chat: non-streaming answer with its receipt checked against the request and the answer", async () => {
  const g = fakeGateway();
  const cusp = new CuspApi({ baseUrl: "http://gw.test/v1", apiKey: "cusp_sk_test", fetch: g.f, gatewayKey: publicKeyOf(gateway) });
  const r = await cusp.chat(req);
  assert.equal(r.completion.choices[0]!.message.content, "Hello!");
  assert.equal(r.check.ok, true, JSON.stringify(r.check.checks));
  assert.equal(r.headers.costMicro, "31");
  assert.equal(r.cusp?.tier, "signed");
  assert.equal(g.seen[0]!.url, "http://gw.test/v1/chat/completions");
  assert.equal((g.seen[0]!.init.headers as Record<string, string>).authorization, "Bearer cusp_sk_test");
});

test("chatStream: chunks arrive in order, the answer is reassembled and the receipt checks", async () => {
  const g = fakeGateway();
  const cusp = new CuspApi({ baseUrl: "http://gw.test", apiKey: "cusp_sk_test", fetch: g.f });
  const seen: string[] = [];
  const r = await cusp.chatStream(req, (c) => {
    const d = c.choices?.[0]?.delta?.content;
    if (typeof d === "string") seen.push(d);
  });
  assert.deepEqual(seen, ["Hel", "lo", "!"]);
  assert.equal(r.completion.choices[0]!.message.content, "Hello!");
  assert.equal(r.completion.usage?.completion_tokens, 3);
  assert.equal(r.check.ok, true, JSON.stringify(r.check.checks));
  assert.equal(r.chunks.length, 4);
});

test("a receipt for a different answer, request, bill or gateway key fails the check", async () => {
  for (const tamper of ["response", "request", "billed"] as const) {
    const cusp = new CuspApi({ baseUrl: "http://gw.test", apiKey: "k", fetch: fakeGateway({ tamper }).f });
    const r = await cusp.chatStream(req);
    assert.equal(r.check.ok, false, tamper);
    const failed = r.check.checks.filter((c) => !c.ok).map((c) => c.name);
    assert.deepEqual(failed, [{ response: "response", request: "request", billed: "billed matches cost" }[tamper]]);
  }
  const wrongKey = new CuspApi({ baseUrl: "http://gw.test", apiKey: "k", fetch: fakeGateway({ gatewayKey: seed(9) }).f, gatewayKey: publicKeyOf(gateway) });
  assert.deepEqual((await wrongKey.chat(req)).check.checks.filter((c) => !c.ok).map((c) => c.name), ["gateway key"]);
});

test("strict mode throws CuspCheckError on a failed check", async () => {
  const cusp = new CuspApi({ baseUrl: "http://gw.test", apiKey: "k", fetch: fakeGateway({ tamper: "response" }).f, strict: true });
  await assert.rejects(cusp.chat(req), (e: unknown) => e instanceof CuspCheckError && e.check.checks.some((c) => c.name === "response" && !c.ok));
});

test("gateway errors surface as CuspApiError in OpenAI's shape", async () => {
  const cusp = new CuspApi({ baseUrl: "http://gw.test", apiKey: "wrong", fetch: fakeGateway().f });
  await assert.rejects(cusp.account(), (e: unknown) => e instanceof CuspApiError && e.status === 401 && e.code === "invalid_api_key");
  assert.equal((await new CuspApi({ baseUrl: "http://gw.test", apiKey: "cusp_sk_test", fetch: fakeGateway().f }).account()).mode, "credits");
  assert.equal((await new CuspApi({ baseUrl: "http://gw.test", fetch: fakeGateway().f }).models())[0]!.id, "qwen/qwen3-8b");
});

test("checkChunks and checkCompletion work on raw OpenAI SDK output", async () => {
  const g = fakeGateway();
  const cusp = new CuspApi({ baseUrl: "http://gw.test", apiKey: "k", fetch: g.f });
  const s = await cusp.chatStream(req);
  assert.equal(checkChunks(s.chunks, { request: req }).ok, true);
  assert.equal(checkChunks(s.chunks.slice(0, 2).concat(s.chunks.slice(3)), { request: req }).ok, false, "a dropped chunk changes the answer");
  const c = await cusp.chat(req);
  assert.equal(checkCompletion(c.completion, { request: req, payer: "w" }).ok, true);
  assert.equal(checkCompletion(c.completion, { request: req, payer: "someone-else" }).ok, false);
  assert.equal(checkCompletion({ choices: [] }).ok, false);
});

test("hashedRequestFor takes the gateway's seed and max_tokens only where the buyer set none", () => {
  const r = { sampling: { temperature: null, top_p: null, top_k: null, max_tokens: 512, seed: 7 } } as unknown as ReceiptV1;
  assert.deepEqual([hashedRequestFor(req, r).seed, hashedRequestFor(req, r).max_tokens], [7, 512]);
  assert.deepEqual([hashedRequestFor({ ...req, seed: 1, max_tokens: 9 }, r).seed, hashedRequestFor({ ...req, seed: 1, max_completion_tokens: 9 }, r).max_tokens], [1, 9]);
});

test("a fallback answer checks out only when the buyer allowed it and the gateway declared it", async () => {
  const other = "google/gemma-4-26b-a4b-it";
  const run = async (body: Partial<ChatRequest>, declare = true) => {
    const cusp = new CuspApi({ baseUrl: "http://gw.test", apiKey: "k", fetch: fakeGateway({ answerWith: { model: other, declare } }).f });
    return cusp.chatStream({ ...req, ...body });
  };
  const r = await run({});
  assert.equal(r.check.ok, true, JSON.stringify(r.check.checks));
  assert.deepEqual([r.cusp?.model, r.cusp?.requested_model, r.cusp?.receipt?.receipt.model], [other, req.model, other]);
  assert.match(r.cusp!.fallback_reason!, /no live provider/);
  assert.equal((await run({ fallbacks: false, models: [other] })).check.ok, true, "named by the buyer");
  assert.equal((await run({ model: "cusp/auto" })).check.ok, true);
  for (const [why, x] of [
    ["not declared", await run({}, false)],
    ["fallbacks: false", await run({ fallbacks: false })],
    ["allow_fallbacks: false", await run({ provider: { allow_fallbacks: false } })],
  ] as const) {
    assert.deepEqual(x.check.checks.filter((c) => !c.ok).map((c) => c.name), ["model", "request"], why);
  }
  assert.equal(answeringModel(req, { model: other, requested_model: "openai/gpt-oss-20b", fallback_reason: "x" }), req.model, "declared for some other request");
});

test("assembleChunks joins tool-call deltas by index", () => {
  const a = assembleChunks([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "get_", arguments: "{\"a\"" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "weather", arguments: ":1}" } }] }, finish_reason: "tool_calls" }] },
  ]);
  assert.deepEqual(a, { content: null, reasoning: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: "{\"a\":1}" } }], finish_reason: "tool_calls" });
});
