import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@solana/web3.js";

import { decodeBase58, encodeBase58 } from "../src/base58";
import { canonicalJson as legacyCanonical } from "../src/receipt";
import { canonicalJson } from "../src/canonical";
import {
  countersign,
  decodeB64Json,
  encodeB64Json,
  publicKeyOf,
  receiptV1Hash,
  requestHashV1,
  responseHashV1,
  seedFromSecretKey,
  signReceiptV1,
  verifyCountersignature,
  verifyReceiptV1,
  type ReceiptV1,
} from "../src/receipt-v1";
import { helloMessage, makeHello, parseFrame, verifyHello, type NodeInfo } from "../src/node-protocol";

const kp = Keypair.generate();
const key = seedFromSecretKey(kp.secretKey);

function receipt(over: Partial<ReceiptV1> = {}): ReceiptV1 {
  const body = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }], max_tokens: 16, seed: 7 };
  return {
    v: 1,
    requestId: "01JTESTREQUEST0000000000000",
    provider: "Prov1der11111111111111111111111111111111111",
    signer: publicKeyOf(key),
    model: "qwen/qwen3-8b",
    manifestRoot: "ab".repeat(32),
    quantization: "int4",
    kvCacheDtype: null,
    engine: "llama.cpp",
    engineVersion: "b6000",
    gpuClass: "apple-m5-24gb",
    servedVia: "self",
    upstream: null,
    sampling: { temperature: null, top_p: null, top_k: null, max_tokens: 16, seed: 7 },
    requestHash: requestHashV1(body),
    responseHash: responseHashV1({ content: "hello", finish_reason: "stop" }),
    promptTokens: 9,
    completionTokens: 2,
    cachedTokens: 0,
    reasoningTokens: 0,
    finishReason: "stop",
    ttftMs: 40,
    latencyMs: 90,
    servedAt: 1_798_000_000_000,
    offerVersion: 1,
    nonce: "00".repeat(16),
    ...over,
  };
}

test("publicKeyOf matches the Solana keypair", () => {
  assert.equal(publicKeyOf(key), kp.publicKey.toBase58());
  assert.deepEqual(decodeBase58(kp.publicKey.toBase58()), kp.publicKey.toBytes());
  assert.equal(encodeBase58(kp.publicKey.toBytes()), kp.publicKey.toBase58());
});

test("canonicalJson is the same function the v0 receipt used", () => {
  const v = { b: [1, { d: 2, c: null }], a: "x", u: undefined };
  assert.equal(canonicalJson(v), legacyCanonical(v));
  assert.equal(canonicalJson(v), '{"a":"x","b":[1,{"c":null,"d":2}]}');
});

test("a signed receipt verifies and every field is covered", () => {
  const s = signReceiptV1(key, receipt());
  const ok = verifyReceiptV1(s, {
    registeredSigners: [kp.publicKey.toBase58()],
    model: "qwen/qwen3-8b",
    manifestRoot: "ab".repeat(32),
    response: { content: "hello", finish_reason: "stop" },
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.checks));
  for (const [k, v] of Object.entries({ model: "qwen/qwen3-4b", promptTokens: 10, manifestRoot: "cd".repeat(32), servedVia: "upstream" })) {
    const tampered = { ...s, receipt: { ...s.receipt, [k]: v } };
    assert.equal(verifyReceiptV1(tampered).ok, false, `tampering ${k} must break the signature`);
  }
});

test("expectations catch a wrong signer, model and response", () => {
  const s = signReceiptV1(key, receipt());
  const r = verifyReceiptV1(s, { registeredSigners: [Keypair.generate().publicKey.toBase58()], model: "openai/gpt-oss-20b", response: { content: "other", finish_reason: "stop" } });
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.name), ["registered signer", "model", "response"]);
});

test("token counts must be sane", () => {
  const s = signReceiptV1(key, receipt({ cachedTokens: 99 }));
  assert.equal(verifyReceiptV1(s).ok, false);
});

test("requestHashV1 depends on seed and sampling, not key order", () => {
  const a = requestHashV1({ model: "m", messages: [], seed: 1, temperature: 0.5 });
  const b = requestHashV1({ temperature: 0.5, seed: 1, messages: [], model: "m" });
  assert.equal(a, b);
  assert.notEqual(a, requestHashV1({ model: "m", messages: [], seed: 2, temperature: 0.5 }));
  assert.equal(requestHashV1({ model: "m", messages: [] }), requestHashV1({ model: "m", messages: [], seed: null, tools: undefined }));
});

test("countersignature round trip and tamper", () => {
  const r = receipt();
  const c = countersign(key, { requestId: r.requestId, receiptHash: receiptV1Hash(r), billedMicro: "123", payer: "acct", channel: null, cumulativeMicro: null });
  assert.equal(verifyCountersignature(c), true);
  assert.equal(verifyCountersignature({ ...c, billedMicro: "124" }), false);
});

test("b64 json round trip carries unicode", () => {
  const v = { a: "héllo ✓", n: 1 };
  assert.deepEqual(decodeB64Json(encodeB64Json(v)), v);
});

const info: NodeInfo = { version: "0.1.0", engine: "llama.cpp", engineVersion: null, gpuClass: null, capacity: 2, models: [] };

test("hello signs and verifies; stale, tampered and malformed hellos fail", () => {
  const now = 1_798_000_000;
  const h = makeHello(key, "Prov1der11111111111111111111111111111111111", info, now);
  assert.deepEqual(verifyHello(h, now), { ok: true });
  assert.deepEqual(verifyHello(h, now + 61), { ok: false, reason: "stale" });
  assert.deepEqual(verifyHello({ ...h, provider: "Other111111111111111111111111111111111111111" }, now), { ok: false, reason: "signature" });
  assert.deepEqual(verifyHello({ ...h, v: 2 }, now), { ok: false, reason: "version" });
  assert.deepEqual(verifyHello({ t: "hello" }, now), { ok: false, reason: "malformed" });
  assert.equal(new TextDecoder().decode(helloMessage(h)).split("\n")[0], "cusp.node.hello.v1");
});

test("parseFrame rejects junk", () => {
  assert.equal(parseFrame("nope"), null);
  assert.equal(parseFrame("{}"), null);
  assert.deepEqual(parseFrame('{"t":"ping","ts":1}'), { t: "ping", ts: 1 });
});

test("queueMs and prefillMs are optional: absent they leave the hash as it was, present they are signed", () => {
  const plain = receipt();
  assert.equal(receiptV1Hash(receipt({ queueMs: undefined, prefillMs: undefined })), receiptV1Hash(plain));
  const timed = receipt({ queueMs: 3, prefillMs: 25 });
  assert.notEqual(receiptV1Hash(timed), receiptV1Hash(plain));
  const signed = signReceiptV1(key, timed);
  assert.equal(verifyReceiptV1(signed).ok, true);
  assert.equal(verifyReceiptV1({ ...signed, receipt: { ...timed, prefillMs: 1 } }).ok, false);
});
