import assert from "node:assert/strict";
import { test } from "node:test";

import { Hono } from "hono";
import {
  countersign,
  publicKeyOf,
  receiptV1Hash,
  requestHashV1,
  responseHashV1,
  signReceiptV1,
  signTimingStatement,
  type ReceiptV1,
} from "@cusp/sdk/receipt-v1";
import { verify } from "@cusp/sdk/receipt-verify";

import { receiptsRoot } from "../src/anchor/receipts";
import type { Env } from "../src/env";
import { ApiError } from "../src/errors";
import { registerReceiptRoutes, verifyAnswer, type VerifyAnswer } from "../src/receipts/verify";
import { d1 } from "./support/d1";

const seed = (n: number) => ({ seed: new Uint8Array(32).fill(n) });
const hexOf = (b: Uint8Array) => Buffer.from(b).toString("hex");
const providerKey = seed(7);
const gatewayKey = seed(9);
const PROVIDER = "Prov1der11111111111111111111111111111111111";
const ID = "01MTESTVERIFYENDPOINT000001";
const HOUR = 3_600_000;
const T0 = 1_798_000_000_000;

const request = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "What is 2+2?" }], max_tokens: 32, seed: 7 };
const answer = { content: "4", reasoning: null, tool_calls: null, finish_reason: "stop" };

function receipt(): ReceiptV1 {
  return {
    v: 1,
    requestId: ID,
    provider: PROVIDER,
    signer: publicKeyOf(providerKey),
    model: "qwen/qwen3-8b",
    manifestRoot: "ab".repeat(32),
    quantization: "int4",
    kvCacheDtype: null,
    engine: "llama.cpp",
    engineVersion: "b6000",
    gpuClass: null,
    servedVia: "self",
    upstream: null,
    sampling: { temperature: null, top_p: null, top_k: null, max_tokens: 32, seed: 7 },
    requestHash: requestHashV1(request),
    responseHash: responseHashV1(answer),
    promptTokens: 14,
    completionTokens: 2,
    cachedTokens: 0,
    reasoningTokens: 0,
    finishReason: "stop",
    ttftMs: 40,
    latencyMs: 90,
    timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 45, lastTokenAt: T0 + 88 },
    servedAt: T0 + 95,
    offerVersion: 1,
    nonce: "00".repeat(16),
  };
}

/** A gateway database holding one settled answer, its kept bodies, its provider's keys and its hour's anchor. */
async function setup() {
  const db = d1();
  const r = receipt();
  const signed = signReceiptV1(providerKey, r);
  const hash = receiptV1Hash(r);
  const cs = countersign(gatewayKey, { requestId: ID, receiptHash: hash, billedMicro: "42", payer: "acct1", channel: null, cumulativeMicro: null });
  const ts = signTimingStatement(gatewayKey, { requestId: ID, receiptHash: hash, requestHash: r.requestHash, provider: PROVIDER, acceptedAt: T0, dispatchedAt: T0 + 2, firstTokenAt: T0 + 60, lastTokenAt: T0 + 101, doneAt: T0 + 110 });
  await db
    .prepare("INSERT INTO requests (id, account, provider, signer, model, status, billed_micro, receipt_hash, tier, receipt, countersig, timing_sig, manifest_root, created_at) VALUES (?, 'acct1', ?, ?, 'qwen/qwen3-8b', 'ok', '42', ?, 'signed', ?, ?, ?, ?, ?)")
    .bind(ID, PROVIDER, r.signer, hash, JSON.stringify(signed), JSON.stringify(cs), JSON.stringify(ts), r.manifestRoot, T0)
    .run();
  await db.prepare("INSERT INTO requests (id, account, model, status, error, created_at) VALUES ('01MTESTFAILED0000000000001', 'acct1', 'qwen/qwen3-8b', 'error', 'engine_error: boom', ?)").bind(T0).run();
  const { model: _m, ...kept } = request;
  await db.prepare("INSERT INTO request_bodies (id, request, response, created_at) VALUES (?, ?, ?, ?)").bind(ID, JSON.stringify({ ...kept, tools: null, tool_choice: null, response_format: null, temperature: null, top_p: null, top_k: null, stop: null }), JSON.stringify(answer), T0).run();
  await db.prepare("INSERT INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES (?, 'test', 'registered', '10000000', ?, '{}', 1)").bind(PROVIDER, JSON.stringify([r.signer])).run();
  const leaves = [hash, "11".repeat(32), "22".repeat(32)].sort();
  const epoch = Math.floor(T0 / HOUR);
  await db.prepare("INSERT INTO anchors (kind, epoch, root, count, uri, leaves_hash, leaves, signature, posted_at) VALUES ('receipts', ?, ?, 3, NULL, NULL, ?, 'txsig', ?)").bind(epoch, receiptsRoot(leaves), JSON.stringify(leaves), T0).run();
  const env = { DB: db, GATEWAY_KEY: hexOf(gatewayKey.seed) } as unknown as Env;
  return { env, signed, cs, ts, hash };
}

const status = (v: VerifyAnswer, id: string) => v.checks.find((c) => c.id === id)?.status;
const failed = (v: VerifyAnswer) => v.checks.filter((c) => c.status === "fail").map((c) => c.id);

test("a request id passes every check, using the bodies CUSP kept, its provider's keys and the hour's anchor", async () => {
  const { env } = await setup();
  const v = await verifyAnswer(env, { requestId: ID });
  assert.equal(v.ok, true, JSON.stringify(v.checks, null, 1));
  for (const id of ["signature", "registered", "request", "response", "timing", "countersignature", "gateway-key", "gateway-timing", "timing-fits", "anchor"]) assert.equal(status(v, id), "pass", id);
  // No RPC configured in the test: the root on Solana is not read, and the answer says so instead of passing.
  assert.equal(status(v, "anchor-chain"), "skip");
  assert.match(v.checks.find((c) => c.id === "request")!.says, /kept for this id .* never shows it/);
  assert.equal(JSON.stringify(v).includes("What is 2+2"), false, "the kept request is never sent back");
  // The evidence it returns is enough for a browser to get the same verdict itself.
  const again = verify(v);
  assert.equal(again.ok, true);
  assert.equal(again.checks.find((c) => c.id === "anchor")?.status, "pass");
});

test("a stored answer that differs from the signed one fails, and a missing or failed request says why", async () => {
  const { env } = await setup();
  await env.DB.prepare("UPDATE request_bodies SET response = ? WHERE id = ?").bind(JSON.stringify({ ...answer, content: "5" }), ID).run();
  assert.deepEqual(failed(await verifyAnswer(env, { requestId: ID })), ["response"]);
  const none = await verifyAnswer(env, { requestId: "01MTESTFAILED0000000000001" });
  assert.equal(none.ok, false);
  assert.match(none.checks[0]!.says, /no receipt: it failed before an answer, and was not charged/);
  await assert.rejects(verifyAnswer(env, { requestId: "01MNOSUCHREQUEST0000000000" }), (e: unknown) => e instanceof ApiError && e.status === 404);
});

test("a pasted receipt is matched to what CUSP recorded, which fills in the gateway's evidence", async () => {
  const { env, signed } = await setup();
  const v = await verifyAnswer(env, { receipt: signed, response: answer, request });
  assert.equal(v.ok, true, JSON.stringify(failed(v)));
  assert.equal(status(v, "recorded"), "pass");
  assert.equal(status(v, "gateway-timing"), "pass", "the timing statement comes from CUSP's records");
  assert.equal(status(v, "anchor"), "pass");
});

test("a tampered pasted receipt fails: changed fields, a re-signed fake, a raised bill", async () => {
  const { env, signed, cs } = await setup();
  const edited = { ...signed, receipt: { ...signed.receipt, completionTokens: 200 } };
  const a = await verifyAnswer(env, { receipt: edited });
  assert.ok(failed(a).includes("recorded") && failed(a).includes("signature"), JSON.stringify(failed(a)));

  const fake = signReceiptV1(seed(3), { ...receipt(), signer: publicKeyOf(seed(3)) });
  const b = await verifyAnswer(env, { receipt: fake });
  assert.equal(status(b, "signature"), "pass", "the fake is validly signed by its own key");
  assert.equal(status(b, "registered"), "fail", "but that key is not the provider's");
  assert.equal(status(b, "recorded"), "fail");

  const c = await verifyAnswer(env, { receipt: { receipt: signed, countersignature: { ...cs, billedMicro: "4200" } } });
  assert.equal(status(c, "countersignature"), "fail");

  const lateClock = signReceiptV1(providerKey, { ...receipt(), requestId: "01MTESTNOTRECORDED00000001", timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 2, lastTokenAt: T0 + 88 } });
  const d = await verifyAnswer(env, { receipt: lateClock });
  assert.deepEqual(failed(d).sort(), ["recorded", "timing"]);

  const junk = await verifyAnswer(env, { receipt: { hello: "world" } });
  assert.deepEqual(failed(junk), ["receipt"]);
});

test("the routes answer GET by id and POST with an id or a receipt, and refuse bad input", async () => {
  const { env, signed } = await setup();
  const app = new Hono<{ Bindings: Env }>();
  registerReceiptRoutes(app);
  app.onError((e, c) => (e instanceof ApiError ? c.json({ error: e.code }, e.status as 400) : c.json({ error: "internal" }, 500)));
  const get = await app.request(`/v1/receipts/verify?id=${ID}`, {}, env);
  assert.equal(get.status, 200);
  assert.equal(((await get.json()) as VerifyAnswer).ok, true);
  const byId = await app.request("/v1/receipts/verify", { method: "POST", body: JSON.stringify({ request_id: ID }) }, env);
  assert.equal(((await byId.json()) as VerifyAnswer).ok, true);
  const pasted = await app.request("/v1/receipts/verify", { method: "POST", body: JSON.stringify({ receipt: JSON.stringify(signed) }) }, env);
  const p = (await pasted.json()) as VerifyAnswer;
  assert.equal(p.ok, true, JSON.stringify(p.checks.filter((c) => c.status === "fail")));
  assert.equal((await app.request("/v1/receipts/verify?id=no", {}, env)).status, 400);
  assert.equal((await app.request("/v1/receipts/verify", { method: "POST", body: "{nope" }, env)).status, 400);
  assert.equal((await app.request("/v1/receipts/verify", { method: "POST", body: JSON.stringify({}) }, env)).status, 400);
  assert.equal((await app.request("/v1/receipts/verify", { method: "POST", body: "x".repeat(600_000) }, env)).status, 413);
});

test("for CUSP's own node the key check says it is one of CUSP's listed keys, not that it is on Solana", async () => {
  const { env } = await setup();
  const house = { ...env, HOUSE_PROVIDERS: JSON.stringify([{ provider: PROVIDER, name: "cusp-house", operator: "cusp", status: "active", signers: [publicKeyOf(providerKey)], offers: {} }]) } as unknown as Env;
  const v = await verifyAnswer(house, { requestId: ID });
  const c = v.checks.find((x) => x.id === "registered")!;
  assert.equal(c.status, "pass");
  assert.equal(c.label, "The key is one of CUSP's own");
  assert.match(c.says, /not registered on Solana/);
});
