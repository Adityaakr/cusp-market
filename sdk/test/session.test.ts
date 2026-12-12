import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import {
  CuspGatewaySession,
  defaultConfigParams,
  DEFAULT_WINDOW_SECS,
  HEADERS,
  isLoopbackUrl,
  MemoryVoucherStore,
  minBidDeposit,
  newSigningKey,
  outputVerification,
  REAL_MONEY_FLOORS,
  realMoneyViolations,
  requestHash,
  responseHash,
  signReceipt,
  signRequest,
  signVoucher,
  verifyRequestAuth,
  verifyVoucher,
  type ChatRequest,
  type ServeReceipt,
  type SignedReceipt,
  type Voucher,
} from "../src/index";

// ---------------------------------------------------------------- G-1: signed requests

const owner = Keypair.generate().publicKey.toBase58();
const req = { method: "POST", path: "/v1/chat/completions", owner, channel: null, body: '{"model":"m"}' };

test("a signed request verifies, and only for exactly what was signed", () => {
  const k = newSigningKey();
  const now = 1_800_000_000;
  const h = signRequest(k, req, now);
  const ok = verifyRequestAuth(h, req, now);
  assert.ok(ok.ok && ok.signer.equals(k.publicKey));
  for (const changed of [{ body: '{"model":"n"}' }, { owner: Keypair.generate().publicKey.toBase58() }, { channel: "x" }, { path: "/cusp/voucher" }, { method: "GET" }]) {
    assert.equal(verifyRequestAuth(h, { ...req, ...changed }, now).ok, false, JSON.stringify(changed));
  }
});

test("an unsigned, malformed, stale or foreign-signed request is refused", () => {
  const k = newSigningKey();
  const now = 1_800_000_000;
  assert.equal(verifyRequestAuth(undefined, req, now).ok, false);
  assert.equal(verifyRequestAuth("Bearer sk-123", req, now).ok, false);
  assert.equal(verifyRequestAuth(signRequest(k, req, now - 121), req, now).ok, false);
  assert.equal(verifyRequestAuth(signRequest(k, req, now + 121), req, now).ok, false);
  // Someone else's key in the signer field with this key's signature.
  const other = newSigningKey();
  const forged = signRequest(k, req, now).replace(k.publicKey.toBase58(), other.publicKey.toBase58());
  assert.equal(verifyRequestAuth(forged, req, now).ok, false);
});

// ---------------------------------------------------------------- O-2: real-money floors

test("default config meets the real-money floors; the old 1 h / 10 USDC defaults do not", () => {
  const d = defaultConfigParams();
  assert.equal(d.channelDisputeSecs, DEFAULT_WINDOW_SECS);
  assert.equal(d.settleGraceSecs, 72 * 3_600);
  assert.equal(d.minProviderBond, 1_000_000_000n);
  assert.equal(d.minBidDeposit, REAL_MONEY_FLOORS.minBidDeposit);
  assert.deepEqual(realMoneyViolations(d), []);
  const old = { channelDisputeSecs: 3_600, settleGraceSecs: 3_600, clearGraceSecs: 3_600, minProviderBond: 10_000_000n };
  assert.equal(realMoneyViolations(old).length, 4);
  assert.equal(realMoneyViolations({ ...d, settleGraceSecs: REAL_MONEY_FLOORS.windowSecs }).length, 0);
  assert.equal(realMoneyViolations({ ...d, settleGraceSecs: REAL_MONEY_FLOORS.windowSecs - 1 }).length, 1);
});

test("minimum bid deposit is 5 USDC or 0.5% of the reserve value", () => {
  assert.equal(minBidDeposit({ quantity: 1_000_000n, reservePrice: 250_000n }), 5_000_000n);
  // 10B tokens at $0.25/M = $2,500 of reserve value; 0.5% is $12.50.
  assert.equal(minBidDeposit({ quantity: 10_000_000_000n, reservePrice: 250_000n }), 12_500_000n);
});

test("loopback detection and output-verification labels", () => {
  assert.equal(isLoopbackUrl("http://127.0.0.1:18899"), true);
  assert.equal(isLoopbackUrl("http://localhost:8899"), true);
  assert.equal(isLoopbackUrl("https://api.mainnet-beta.solana.com"), false);
  assert.equal(isLoopbackUrl("not a url"), false);
  assert.equal(outputVerification("cusp-stub/llama-3.1-8b-instruct"), "reference-match");
  assert.equal(outputVerification("meta-llama/llama-3.3-70b-instruct"), "not-verified");
});

// ---------------------------------------------------------------- G-6, G-7: a fake gateway

const CHANNEL = Keypair.generate().publicKey.toBase58();
const MODEL = "cusp-stub/test";

/**
 * Enough of the gateway to exercise the session: checks request signatures, serves one request at a time per
 * channel, meters per request, keeps the latest voucher and unvouchered usage, and answers the voucher read-back.
 */
class FakeGateway {
  owed = 0n;
  voucher: Voucher | null = null;
  unvouchered: { requestHash: string; billed: string; receipt: SignedReceipt }[] = [];
  inflight = 0;
  peak = 0;
  served = 0;
  receiptKey = newSigningKey();
  constructor(
    readonly signer: PublicKey,
    readonly perRequest = 10,
    readonly delayMs = 5,
  ) {}

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === "/cusp/vouchers") {
      for (const v of (JSON.parse(body) as { vouchers: Voucher[] }).vouchers) {
        if (verifyVoucher(v, this.signer) && BigInt(v.cumulative) <= this.owed && BigInt(v.cumulative) > BigInt(this.voucher?.cumulative ?? "0")) this.voucher = v;
        if (BigInt(v.cumulative) >= this.owed) this.unvouchered = [];
      }
      return Response.json({ accepted: 1 });
    }
    const auth = verifyRequestAuth(headers.get(HEADERS.auth), { method, path: url.pathname, owner: headers.get(HEADERS.buyer) ?? "", channel: headers.get(HEADERS.channel), body });
    if (!auth.ok || !auth.signer.equals(this.signer)) return Response.json({ error: { message: "unauthorized" } }, { status: 401 });
    if (url.pathname === "/cusp/voucher") return Response.json({ channel: CHANNEL, voucher: this.voucher, owed: this.owed.toString(), pending: this.unvouchered });
    // chat
    if (this.owed > BigInt(this.voucher?.cumulative ?? "0")) return Response.json({ error: { message: "unpaid usage" } }, { status: 402 });
    if (this.inflight > 0) return Response.json({ error: { message: "busy" } }, { status: 429 });
    this.inflight++;
    this.peak = Math.max(this.peak, this.inflight);
    await new Promise((r) => setTimeout(r, this.delayMs));
    this.inflight--;
    const chat = JSON.parse(body) as ChatRequest;
    const content = `[stub] answer ${this.served}`;
    const receipt: ServeReceipt = {
      provider: this.receiptKey.publicKey.toBase58(),
      signer: this.receiptKey.publicKey.toBase58(),
      block: null,
      channel: null,
      model: chat.model,
      weightsHash: "00",
      requestHash: requestHash(chat),
      responseHash: responseHash(content),
      promptTokens: 4,
      completionTokens: this.perRequest - 4,
      totalTokens: this.perRequest,
      latencyMs: 1,
      servedAt: Date.now(),
      nonce: String(this.served),
    };
    const signed = signReceipt(this.receiptKey, receipt);
    this.owed += BigInt(this.perRequest);
    this.served++;
    this.unvouchered.push({ requestHash: receipt.requestHash, billed: String(this.perRequest), receipt: signed });
    return Response.json({
      id: "x",
      object: "chat.completion",
      created: 0,
      model: chat.model,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: this.perRequest - 4, total_tokens: this.perRequest },
      cusp: { receipt: signed, channel: CHANNEL, owed: this.owed.toString(), provider: receipt.provider, stub: true, metering: { provider: String(this.perRequest), gateway: String(this.perRequest), billed: String(this.perRequest), flagged: false } },
    });
  };
}

const ownerKey = Keypair.generate().publicKey;
const ask = (i: number): ChatRequest => ({ model: MODEL, messages: [{ role: "user", content: `task ${i}` }], max_tokens: 8 });

test("ten concurrent calls on one session are sent one at a time and all paid", async () => {
  const k = newSigningKey();
  const gw = new FakeGateway(k.publicKey);
  const s = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: gw.fetch });
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => s.chat(ask(i))));
  assert.equal(gw.peak, 1);
  assert.equal(gw.served, 10);
  assert.deepEqual(
    results.map((r) => r.owed),
    Array.from({ length: 10 }, (_, i) => BigInt((i + 1) * 10)),
  );
  assert.equal(gw.voucher?.cumulative, "100");
});

test("a restarted session resumes from its own latest voucher (the old session state is gone)", async () => {
  const k = newSigningKey();
  const gw = new FakeGateway(k.publicKey);
  const first = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: gw.fetch });
  for (let i = 0; i < 3; i++) await first.chat(ask(i));
  const restarted = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: gw.fetch });
  const r = await restarted.chat(ask(3));
  assert.equal(r.owed, 40n);
  assert.ok(r.verification.ok);
  assert.equal(gw.voucher?.cumulative, "40");
});

test("restore adopts only vouchers the session's own key signed", () => {
  const k = newSigningKey();
  const s = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k });
  const ch = new PublicKey(CHANNEL);
  assert.equal(s.restore([signVoucher(newSigningKey(), ch, 999n)]), 0);
  assert.equal(s.owedOn(CHANNEL), 0n);
  assert.equal(s.restore([signVoucher(k, ch, 50n), signVoucher(k, ch, 30n)]), 1);
  assert.equal(s.owedOn(CHANNEL), 50n);
});

test("a crash after serving, before signing: the session pays only for the request it recorded sending", async () => {
  const k = newSigningKey();
  const gw = new FakeGateway(k.publicKey);
  const store = new MemoryVoucherStore();
  const s = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, store, fetchImpl: gw.fetch });
  await s.chat(ask(0));
  // The next response is lost: the gateway served and metered it, the session never saw it.
  const lost = new CuspGatewaySession({
    gatewayUrl: "http://gw",
    owner: ownerKey,
    signer: k,
    store,
    fetchImpl: async (input, init) => {
      await gw.fetch(input, init);
      throw new Error("connection reset");
    },
  });
  await assert.rejects(lost.chat(ask(1), { channel: CHANNEL }));
  assert.equal(gw.owed, 20n);
  assert.equal(gw.voucher?.cumulative, "10");
  // On restart the session reads back its voucher and the pending receipt, recognises the request, and pays.
  const resumed = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, store, fetchImpl: gw.fetch });
  const r = await resumed.chat(ask(2), { channel: CHANNEL });
  assert.equal(r.owed, 30n);
  assert.equal(gw.voucher?.cumulative, "30");
});

test("usage the session did not send is never signed for", async () => {
  const k = newSigningKey();
  const gw = new FakeGateway(k.publicKey);
  const s = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: gw.fetch });
  await s.chat(ask(0));
  // A request this session has no record of (say, from a leaked key) is served and left unpaid.
  const other = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: async (i, init) => (await gw.fetch(i, init), new Response("{}", { status: 599 })) });
  await assert.rejects(other.chat(ask(9)));
  const fresh = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: gw.fetch });
  await assert.rejects(fresh.chat(ask(1), { channel: CHANNEL }), /did not send/);
  assert.equal(gw.voucher?.cumulative, "10");
});

test("the session refuses to pay more than the provider signed for", async () => {
  const k = newSigningKey();
  const gw = new FakeGateway(k.publicKey);
  const lying: typeof fetch = async (input, init) => {
    const r = await gw.fetch(input, init);
    if (!String(typeof input === "string" ? input : (input as URL).toString()).endsWith("/chat/completions")) return r;
    const j = (await r.json()) as { cusp: { owed: string; metering: { billed: string } } };
    j.cusp.owed = String(BigInt(j.cusp.owed) + 5n);
    j.cusp.metering.billed = String(BigInt(j.cusp.metering.billed) + 5n);
    return Response.json(j);
  };
  const s = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: lying });
  await assert.rejects(s.chat(ask(0)), /metered tokens/);
  assert.equal(gw.voucher, null);
});

test("a saved voucher older than the latest one this key signed is caught up, not a failed check", async () => {
  const k = newSigningKey();
  const gw = new FakeGateway(k.publicKey);
  const first = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, fetchImpl: gw.fetch });
  for (let i = 0; i < 3; i++) await first.chat(ask(i));
  // A browser tab whose storage still holds the first voucher.
  const store = new MemoryVoucherStore();
  store.save({ vouchers: [signVoucher(k, new PublicKey(CHANNEL), 10n)], inflight: [] });
  const tab = new CuspGatewaySession({ gatewayUrl: "http://gw", owner: ownerKey, signer: k, store, fetchImpl: gw.fetch });
  const r = await tab.chat(ask(3), { channel: CHANNEL });
  assert.equal(r.owed, 40n);
  assert.equal(gw.voucher?.cumulative, "40");
});
