/**
 * The SDK's metered x402 clients (`@cusp/sdk/x402-session`, and `X402Client` with `upto`) against the real front door on
 * a fake chain: what they sign is what the gateway accepts, and what they check is what it answers.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";
import { countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signDetached, signReceiptV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import { hashedRequestFor } from "@cusp/sdk/response";
import { X402Client, X402SpendError, type PaymentRequired } from "@cusp/sdk/x402";
import { MemoryX402SessionStore, X402Session, X402SessionError, batchAuthorizationPayload, type X402SessionOptions } from "@cusp/sdk/x402-session";
import { Keypair } from "@solana/web3.js";

import { CuspPaymentEngine, memoryBackends } from "../src/payments/engine";
import { FrontDoor, X402_OFFERS } from "../src/payments/front-door";
import { keySigner } from "../src/payments/solana";
import { b64 } from "../src/payments/wire";
import { authorizationPayload } from "../src/payments/x402-metered";
import { FakeChain } from "./payments/fake-chain";

const kp = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const addr = (n: number) => kp(n).publicKey.toBase58();
const payer = kp(81);
const P = payer.publicKey.toBase58();
const mint = addr(85);
const vault = addr(84);
const NODE = { seed: new Uint8Array(32).fill(11) };
const GATEWAY = { seed: new Uint8Array(32).fill(12) };
const ask = (max_tokens: number) => ({ model: "qwen/qwen3-8b", messages: [{ role: "user" as const, content: "hi" }], max_tokens });

interface Gateway {
  chain: FakeChain;
  cost: bigint;
  status: number;
  calls: string[];
  edit: ((r: Response) => Response | Promise<Response>) | null;
  fetch: typeof fetch;
}

/** A gateway whose price is max_tokens micro-USDC at most, and whose answers cost `cost`. */
function gateway(): Gateway {
  const chain = new FakeChain(addr(86), vault);
  const life = keySigner(kp(82).secretKey.slice(0, 32));
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ session: { operatorKey: { seed: new Uint8Array(32).fill(83) } }, ledger: { routerKey: { seed: new Uint8Array(32).fill(5) } } }) });
  const door = new FrontDoor({ engine, rpc: chain.rpc, lifecycle: life, operator: addr(83), vault, mint, mppNetwork: "localnet", x402Network: "solana:localnet", pricePerTokenMicro: 1n, suggestedDepositMicro: 1_000_000n, minimumDepositMicro: 100_000n, maxDepositMicro: 5_000_000n, challengeSecret: new Uint8Array(32).fill(7), realm: "cusp.test", treasuryOwner: life.publicKey, x402Schemes: [...X402_OFFERS] });
  const g: Gateway = {
    chain,
    cost: 30n,
    status: 200,
    calls: [] as string[],
    /** Changes a response on its way back. */
    edit: null,
    fetch: (async (url: string, init: RequestInit = {}) => {
      const headers = init.headers as Record<string, string>;
      const paid = headers["payment-signature"] ? (JSON.parse(atob(headers["payment-signature"])) as { payload: { type?: string } }).payload.type ?? "one" : "quote";
      g.calls.push(paid);
      const req = new Request(url, init);
      if (init.method !== "POST") return door.handleGet(req);
      const body = JSON.parse(String(init.body)) as ReturnType<typeof ask>;
      const r = await door.handle(req, BigInt(body.max_tokens), async ({ requestId }) => {
        if (g.status !== 200) return { status: g.status, json: { error: { message: "no provider" } }, actualMicro: 0n, receipt: null };
        const draft = { v: 1, requestId, provider: addr(87), signer: publicKeyOf(NODE), model: body.model, manifestRoot: "ef".repeat(32), quantization: "int4", kvCacheDtype: null, engine: "x", engineVersion: null, gpuClass: null, servedVia: "self", upstream: null, sampling: { temperature: null, top_p: null, top_k: null, max_tokens: body.max_tokens, seed: 1 }, requestHash: "", responseHash: responseHashV1({ content: "Seven.", finish_reason: "stop" }), promptTokens: 7, completionTokens: 2, cachedTokens: 0, reasoningTokens: 0, finishReason: "stop", ttftMs: 3, latencyMs: 6, servedAt: 1, offerVersion: 1, nonce: randomNonceHex() } as ReceiptV1;
        const receipt = { ...draft, requestHash: requestHashV1(hashedRequestFor(body, draft)) };
        const signed = signReceiptV1(NODE, receipt);
        const billedMicro = g.cost.toString();
        const cusp = { requestId, provider: receipt.provider, model: body.model, manifestRoot: receipt.manifestRoot, tier: "signed", costMicro: billedMicro, receipt: signed, countersignature: countersign(GATEWAY, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro, payer: "w", channel: null, cumulativeMicro: null }) };
        return { status: 200, json: { id: requestId, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Seven." }, finish_reason: "stop" }], cusp }, actualMicro: g.cost, receipt: signed };
      });
      return g.edit ? g.edit(r) : r;
    }) as typeof fetch,
  };
  return g;
}
const session = (g: ReturnType<typeof gateway>, o: Partial<X402SessionOptions> = {}) => new X402Session({ payer, depositMicro: 1_000n, baseUrl: "https://cusp.test", assets: [mint], fetch: g.fetch, ...o });
const editPayment = (r: Response, f: (p: { extra: { voucher: { maxClaimableAmount: string; signature: string; channelId: string }; chargedAmount: string } }) => void) => {
  const p = JSON.parse(atob(r.headers.get("payment-response")!));
  f(p);
  const headers = new Headers(r.headers);
  headers.set("payment-response", b64(new TextEncoder().encode(JSON.stringify(p))));
  return new Response(r.body, { status: r.status, headers });
};

test("the payer signs the bytes the gateway verifies", () => {
  const f = { channelId: addr(1), payer: P, operator: addr(3), requestId: "réq-1", authorizedAmount: 123_456n, expiresAt: 1_900_000_000 };
  assert.deepEqual(batchAuthorizationPayload(f), authorizationPayload(f));
});

test("session: one deposit, one request per call, exact spend, and the rest back", async () => {
  const g = gateway();
  const s = session(g);
  const first = await s.chat(ask(100));
  assert.equal(first.check.ok, true, JSON.stringify(first.check.checks.filter((c) => !c.ok)));
  assert.equal(first.chargedMicro, "30");
  assert.ok(first.transaction);
  for (const [cost, total] of [[1n, "31"], [100n, "131"]] as const) {
    g.cost = cost;
    const r = await s.chat(ask(100));
    assert.equal(r.spentMicro, total);
    assert.equal(r.transaction, null);
  }
  assert.deepEqual(g.calls, ["quote", "deposit", "authorization", "authorization"], "after the first, a request is one round trip");
  assert.deepEqual(g.chain.sent, ["open"]);
  const back = await s.refund();
  assert.deepEqual([back.refundedMicro, back.chargedMicro], ["869", "131"]);
  assert.equal(g.chain.balances.get(P), -131n);
  assert.equal(g.chain.balances.get(vault), 131n);
  g.cost = 30n;
  await s.chat(ask(100));
  assert.equal(g.chain.sent.filter((x) => x === "open").length, 2, "a closed session opens a new channel");
});

test("session: calls made at once are all paid, one after another", async () => {
  const g = gateway();
  const s = session(g);
  const rs = await Promise.all([1, 2, 3, 4].map(() => s.chat(ask(100))));
  assert.deepEqual(rs.map((r) => r.spentMicro), ["30", "60", "90", "120"]);
  assert.deepEqual(g.chain.sent, ["open"]);
});

test("session: tops up when the deposit runs low, and never past its cap", async () => {
  const g = gateway();
  g.cost = 400n;
  const s = session(g, { depositMicro: 500n, maxEscrowMicro: 1_200n });
  await s.chat(ask(400));
  const second = await s.chat(ask(400));
  assert.equal(second.depositMicro, "1000");
  assert.ok(second.transaction, "the top-up's transaction");
  const third = await s.chat(ask(400));
  assert.equal(third.depositMicro, "1200", "the last top-up is cut to the cap");
  await assert.rejects(s.chat(ask(400)), X402SpendError);
  assert.equal(g.chain.balances.get(P), -1_200n);
  assert.deepEqual(g.chain.sent, ["open", "topUp", "topUp"]);
  await assert.rejects(session(gateway(), { maxPerRequestMicro: 50n }).chat(ask(51)), X402SpendError);
  await assert.rejects(session(gateway(), { depositMicro: 50n }).chat(ask(51)), X402SpendError);
  await assert.rejects(session(gateway(), { operators: [addr(9)] }).chat(ask(5)), /not one of yours/);
});

test("session: a restart carries on with the same channel", async () => {
  const g = gateway();
  const store = new MemoryX402SessionStore();
  await session(g, { store }).chat(ask(100));
  assert.equal((await session(g, { store }).chat(ask(100))).spentMicro, "60");
  assert.deepEqual(g.chain.sent, ["open"]);
});

test("session: a request that fails costs nothing and the session goes on", async () => {
  const g = gateway();
  const s = session(g);
  await s.chat(ask(100));
  g.status = 503;
  await assert.rejects(s.chat(ask(100)), /cost nothing/);
  g.status = 200;
  assert.equal((await s.chat(ask(100))).spentMicro, "60");
});

test("session: an answer lost on the way is accounted for by the next voucher", async () => {
  const g = gateway();
  const s = session(g);
  await s.chat(ask(100));
  g.edit = () => {
    throw new TypeError("network");
  };
  await assert.rejects(s.chat(ask(100)), /network/);
  g.edit = null;
  // All of the deposit was authorized to the lost request, so the next one asks for its price first.
  assert.equal((await s.chat(ask(100))).spentMicro, "90");
  assert.deepEqual(g.chain.sent, ["open"]);
});

test("session: with a per-request cap, a lost answer blocks only that much", async () => {
  const g = gateway();
  const s = session(g, { maxPerRequestMicro: 100n });
  await s.chat(ask(100));
  g.edit = () => {
    throw new TypeError("network");
  };
  await assert.rejects(s.chat(ask(100)), /network/);
  g.edit = null;
  const r = await s.chat(ask(100));
  assert.equal(r.spentMicro, "90", "the lost request's 30 and this one's");
  assert.equal((await s.current())!.unseenMicro, "0");
});

test("session: a charge that does not match its receipt or its voucher halts it, and refund still works", async () => {
  const forged = (n: bigint, channel: string) => encodeBase58(Uint8Array.from(Buffer.from(signDetached(GATEWAY, new TextEncoder().encode(`${channel}${n}`)), "hex")));
  for (const [name, f] of [
    ["a voucher CUSP's key did not sign", (p) => void (p.extra.voucher.signature = forged(1n, p.extra.voucher.channelId))],
    ["a total raised after signing", (p) => void (p.extra.voucher.maxClaimableAmount = "90")],
    ["another charge than the receipt's", (p) => void (p.extra.chargedAmount = "29")],
  ] as [string, Parameters<typeof editPayment>[1]][]) {
    const g = gateway();
    const s = session(g);
    await s.chat(ask(100));
    g.edit = (r) => editPayment(r, f);
    await assert.rejects(s.chat(ask(100)), X402SessionError, name);
    g.edit = null;
    const calls = g.calls.length;
    await assert.rejects(s.chat(ask(100)), /halted/, name);
    assert.equal(g.calls.length, calls, "nothing more is signed");
    assert.equal((await s.refund()).chargedMicro, "60");
  }
});

test("session: a deposit that landed unseen is used, not paid twice", async () => {
  const g = gateway();
  const s = session(g);
  g.chain.lostAnswer = true;
  await assert.rejects(s.chat(ask(100)), /payment refused/);
  g.chain.lostAnswer = false;
  assert.equal((await s.chat(ask(100))).spentMicro, "30");
  assert.deepEqual(g.chain.sent, ["open"]);
});

test("X402Client upto: pays what the answer cost, and its cap counts that", async () => {
  const g = gateway();
  const c = new X402Client({ payer, baseUrl: "https://cusp.test", maxTotalMicro: 150n, assets: [mint], scheme: "upto", fetch: g.fetch });
  for (const spent of ["30", "60"]) {
    const r = await c.chat(ask(90));
    assert.equal(r.check.ok, true, JSON.stringify(r.check.checks.filter((x) => !x.ok)));
    assert.deepEqual([r.quotedMicro, r.paidMicro, r.spentMicro], ["90", "30", spent]);
    assert.ok(r.payment!.transaction);
  }
  assert.equal(g.chain.balances.get(P), -60n);
  await assert.rejects(c.chat(ask(91)), X402SpendError);
});

test("X402Client exact still pays the ceiling, from every offer a gateway makes", async () => {
  const g = gateway();
  const c = new X402Client({ payer, baseUrl: "https://cusp.test", maxTotalMicro: 150n, assets: [mint], fetch: g.fetch });
  const pr: PaymentRequired = await c.quote(ask(90));
  assert.equal(pr.accepts.length, 4);
  assert.equal((await c.chat(ask(90))).paidMicro, "90");
});
