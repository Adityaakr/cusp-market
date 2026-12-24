import assert from "node:assert/strict";
import { test } from "node:test";

import { PublicKey } from "@solana/web3.js";

import { CuspCheckError, type ChatRequest } from "../src/api";
import { encodeBase58 } from "../src/base58";
import { verifyPcVoucher } from "../src/payment-channels";
import { countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, type ReceiptV1 } from "../src/receipt-v1";
import { verifyRequestAuth } from "../src/request-auth";
import { AUTH_HEADER, CHANNEL_HEADER, CuspSession, CuspSessionError, MemorySessionStore, VOUCHER_HEADER, type ChannelVoucher } from "../src/session";

const seed = (n: number) => ({ seed: new Uint8Array(32).fill(n) });
const node = seed(1);
const gateway = seed(2);
const sessionKey = seed(4);
const channel = encodeBase58(new Uint8Array(32).fill(7));
const provider = publicKeyOf(seed(3));

const decodeVoucher = (h: string): ChannelVoucher => {
  const b64 = h.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as ChannelVoucher;
};

/** The gateway side of session mode, as api/src/payments/session-mode.ts runs it: voucher through N−1, credit for N. */
function sessionGateway(opts: { bill?: bigint; lieCumulative?: boolean } = {}) {
  let billed = 0n;
  const vouchers: ChannelVoucher[] = [];
  const f = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const h = init.headers as Record<string, string>;
    const body = String(init.body);
    assert.equal(h[CHANNEL_HEADER], channel);
    const v = decodeVoucher(h[VOUCHER_HEADER]!);
    assert.ok(verifyPcVoucher(v), "voucher verifies with the Foundation payload");
    assert.equal(v.signer, publicKeyOf(sessionKey));
    assert.equal(BigInt(v.cumulative), billed, "request N carries the voucher for exactly what was billed through N−1");
    const auth = verifyRequestAuth(h[AUTH_HEADER], { method: "POST", path: new URL(String(url)).pathname, owner: channel, channel, body });
    assert.ok(auth.ok && auth.signer.equals(new PublicKey(v.signer)), "x-cusp-auth by the voucher's key, owner = channel");
    vouchers.push(v);
    const req = JSON.parse(body) as ChatRequest;
    const requestId = `01JREQ${vouchers.length.toString().padStart(20, "0")}`;
    const hashed = { model: req.model, messages: req.messages, tools: null, tool_choice: null, response_format: null, max_tokens: 64, temperature: null, top_p: null, top_k: null, seed: 5, stop: null };
    const receipt: ReceiptV1 = {
      v: 1, requestId, provider, signer: publicKeyOf(node), model: req.model, manifestRoot: "cd".repeat(32), quantization: "int4", kvCacheDtype: null, engine: "llama.cpp", engineVersion: null, gpuClass: null, servedVia: "self", upstream: null,
      sampling: { temperature: null, top_p: null, top_k: null, max_tokens: 64, seed: 5 }, requestHash: requestHashV1(hashed), responseHash: responseHashV1({ content: "ok", finish_reason: "stop" }),
      promptTokens: 4, completionTokens: 1, cachedTokens: 0, reasoningTokens: 0, finishReason: "stop", ttftMs: 1, latencyMs: 2, servedAt: 1, offerVersion: 1, nonce: randomNonceHex(),
    };
    const cost = opts.bill ?? 25n;
    const cumulative = billed + cost + (opts.lieCumulative ? 1n : 0n);
    billed += cost;
    const cs = countersign(gateway, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro: cost.toString(), payer: channel, channel, cumulativeMicro: cumulative.toString() });
    const cusp = { requestId, provider, model: req.model, manifestRoot: "cd".repeat(32), tier: "signed", costMicro: cost.toString(), receipt: signReceiptV1(node, receipt), countersignature: cs };
    return Response.json({ id: requestId, object: "chat.completion", created: 1, model: req.model, choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], cusp });
  };
  return { f: f as typeof fetch, vouchers };
}

const req: ChatRequest = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }] };

test("session: each request signs exactly what was billed before it, after checking the receipt", async () => {
  const g = sessionGateway();
  const store = new MemorySessionStore();
  const s = new CuspSession({ baseUrl: "http://gw.test", channel, sessionKey, store, fetch: g.f, gatewayKey: publicKeyOf(gateway), depositMicro: 1_000n });
  for (let i = 0; i < 3; i++) assert.equal((await s.chat(req)).check.ok, true);
  assert.deepEqual(g.vouchers.map((v) => v.cumulative), ["0", "25", "50"]);
  const st = await s.current();
  assert.deepEqual([st.acceptedMicro, st.requests, st.halted], ["75", 3, null]);
  assert.equal((await s.voucher()).cumulative, "75", "the closing voucher covers every accepted request");
  // A new session object on the same store picks up where the last left off.
  const again = new CuspSession({ baseUrl: "http://gw.test", channel, sessionKey, store, fetch: g.f });
  assert.equal((await again.current()).acceptedMicro, "75");
});

test("session: a cumulative that grew by more than the bill halts the session and signs nothing more", async () => {
  const g = sessionGateway({ lieCumulative: true });
  const s = new CuspSession({ baseUrl: "http://gw.test", channel, sessionKey, fetch: g.f });
  await assert.rejects(s.chat(req), (e: unknown) => e instanceof CuspCheckError && e.check.checks.some((c) => c.name === "cumulative" && !c.ok));
  assert.match((await s.current()).halted ?? "", /cumulative/);
  assert.equal((await s.current()).acceptedMicro, "0");
  await assert.rejects(s.chat(req), CuspSessionError);
  assert.equal(g.vouchers.length, 1);
});

test("session: per-request cap and deposit are enforced by the buyer", async () => {
  const capped = new CuspSession({ baseUrl: "http://gw.test", channel, sessionKey, fetch: sessionGateway({ bill: 500n }).f, maxPerRequestMicro: 100n });
  await assert.rejects(capped.chat(req), (e: unknown) => e instanceof CuspCheckError && e.check.checks.some((c) => c.name === "per-request cap" && !c.ok));
  const small = new CuspSession({ baseUrl: "http://gw.test", channel, sessionKey, fetch: sessionGateway({ bill: 60n }).f, depositMicro: 100n });
  await small.chat(req);
  await assert.rejects(small.chat(req), (e: unknown) => e instanceof CuspCheckError && e.check.checks.some((c) => c.name === "within deposit" && !c.ok));
});

test("session: one request at a time", async () => {
  const s = new CuspSession({ baseUrl: "http://gw.test", channel, sessionKey, fetch: sessionGateway().f });
  const a = s.chat(req);
  await assert.rejects(s.chat(req), CuspSessionError);
  await a;
});
