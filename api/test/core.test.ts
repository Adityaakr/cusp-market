import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";

import { encodeBase58 } from "@cusp/sdk/base58";

import { isPubkey, issueSession, looksLikeApiKey, makeChallenge, newApiKey, readSession, signinOrigin, verifySignin } from "../src/auth/tokens";
import { CATALOG, findModel } from "../src/catalog/models";
import { StreamAssembler } from "../src/chat/assemble";
import { prepareChat } from "../src/chat/prepare";
import { ulid } from "../src/ids";
import { buyerCost, displayPrice, estimatePromptTokens, providerCost, worstCase } from "../src/pricing";
import { routeEndpoints, weightedOrder, type Endpoint } from "../src/routing/route";

const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
const price = { priceIn: 50_000n, priceOut: 150_000n, priceCached: 25_000n };

test("provider cost rounds up to the micro-USDC and splits fees", () => {
  // 1,000 prompt (200 cached) and 500 completion tokens at $0.05/$0.15/$0.025 per 1M.
  const u = { promptTokens: 1000, completionTokens: 500, cachedTokens: 200 };
  assert.equal(providerCost(u, price), 120n); // (800*50000 + 200*25000 + 500*150000) / 1e6 = 120
  const c = buyerCost(u, price, fees);
  assert.deepEqual(c, { provider: 120n, cusp: 3n, developer: 2n, total: 125n });
  assert.equal(providerCost({ promptTokens: 1, completionTokens: 0, cachedTokens: 0 }, price), 1n);
  assert.equal(providerCost({ promptTokens: 0, completionTokens: 0, cachedTokens: 0 }, price), 0n);
});

test("worst case covers max_tokens and display price includes fees", () => {
  const w = worstCase(estimatePromptTokens([{ role: "user", content: "hi" }], null), 4096, price, fees);
  assert.ok(w >= buyerCost({ promptTokens: 0, completionTokens: 4096, cachedTokens: 0 }, price, fees).total);
  assert.deepEqual(displayPrice(price, fees), { prompt: 51_500n, completion: 154_500n, cached: 25_750n });
});

function ep(over: Partial<Endpoint>): Endpoint {
  return {
    provider: "P",
    signer: "S",
    name: "p",
    operator: "independent",
    model: "qwen/qwen3-8b",
    manifestRoot: "r",
    quantization: "int4",
    contextLength: 32768,
    maxOutput: 16384,
    supports: { tools: true, json: true, reasoning: true },
    price,
    offerVersion: 1,
    status: "active",
    tier: "signed",
    scoreBps: 9000,
    capacity: 4,
    inflight: 0,
    ttftP50Ms: 200,
    tpsP50: 40,
    ...over,
  };
}
const needs = { tools: false, json: false, contextNeeded: 1000, maxTokens: 100 };

test("routing filters by preferences and needs", () => {
  const eps = [
    ep({ provider: "A", name: "alpha" }),
    ep({ provider: "B", name: "beta", quantization: "bf16", price: { priceIn: 100_000n, priceOut: 300_000n, priceCached: 50_000n } }),
    ep({ provider: "C", name: "gamma", status: "suspended" }),
    ep({ provider: "D", name: "delta", inflight: 4 }),
    ep({ provider: "E", name: "eps", supports: { tools: false, json: true, reasoning: false } }),
  ];
  assert.deepEqual(routeEndpoints(eps, { sort: "price" }, needs, fees).endpoints.map((e) => e.provider), ["A", "E", "B"]);
  assert.deepEqual(routeEndpoints(eps, { quantizations: ["bf16"] }, needs, fees).endpoints.map((e) => e.provider), ["B"]);
  assert.deepEqual(routeEndpoints(eps, { ignore: ["alpha"], sort: "price" }, needs, fees).endpoints.map((e) => e.provider), ["E", "B"]);
  assert.deepEqual(routeEndpoints(eps, { only: ["beta", "A"], sort: "price" }, needs, fees).endpoints.map((e) => e.provider), ["A", "B"]);
  assert.deepEqual(routeEndpoints(eps, { sort: "price" }, { ...needs, tools: true }, fees).endpoints.map((e) => e.provider), ["A", "B"]);
  assert.deepEqual(routeEndpoints(eps, { max_price: { completion: 0.2 }, sort: "price" }, needs, fees).endpoints.map((e) => e.provider), ["A", "E"]);
  assert.deepEqual(routeEndpoints(eps, { order: ["beta"], sort: "price" }, needs, fees).endpoints.map((e) => e.provider), ["B", "A", "E"]);
  assert.equal(routeEndpoints(eps, { allow_fallbacks: false, sort: "price" }, needs, fees).endpoints.length, 1);
  const r = routeEndpoints(eps, {}, { ...needs, contextNeeded: 40_000 }, fees);
  assert.equal(r.endpoints.length, 0);
  // The full node (D) cannot fit the context either: "at capacity" counts only nodes that could otherwise serve.
  assert.equal(r.dropped.context, 4);
});

test("default order favours cheap, high-score endpoints but keeps others", () => {
  const cheap = ep({ provider: "cheap" });
  const dear = ep({ provider: "dear", price: { priceIn: 200_000n, priceOut: 600_000n, priceCached: 100_000n } });
  let seq = 0;
  const rand = () => ((seq = (seq * 9301 + 49297) % 233280) / 233280);
  let cheapFirst = 0;
  for (let i = 0; i < 1000; i++) if (weightedOrder([dear, cheap], rand)[0]!.provider === "cheap") cheapFirst++;
  assert.ok(cheapFirst > 900 && cheapFirst < 1000, `cheap first ${cheapFirst}/1000`);
});

test("prepareChat forwards only hashed fields, assigns a seed, rejects bad input", () => {
  const m = findModel("qwen/qwen3-8b")!;
  const p = prepareChat({ model: "qwen3-8b", messages: [{ role: "user", content: "hi" }], stream: true, presence_penalty: 1, provider: { sort: "price" } }, m, 42);
  // No max_tokens: the default, flagged so routing clamps it per endpoint; a set one is not flagged.
  assert.equal(p.needs.maxTokensDefault, true);
  assert.equal(prepareChat({ model: "qwen3-8b", messages: [{ role: "user", content: "hi" }], max_tokens: 64 }, m, 1).needs.maxTokensDefault, false);
  assert.equal(p.hashed.seed, 42);
  assert.equal(p.hashed.max_tokens, m.defaultMaxTokens);
  assert.equal(p.clientStream, true);
  assert.deepEqual(p.prefs, { sort: "price" });
  assert.equal("presence_penalty" in p.forward, false);
  assert.equal(p.forward.stream, true);
  assert.equal(prepareChat({ messages: [{ role: "user", content: "x" }], seed: 7, max_tokens: 10 }, m, 1).hashed.seed, 7);
  assert.throws(() => prepareChat({ messages: [] }, m, 1), /non-empty/);
  assert.throws(() => prepareChat({ messages: [{ role: "user", content: "x" }], n: 2 }, m, 1), /not supported/);
  assert.throws(() => prepareChat({ messages: [{ role: "user", content: "x" }], max_tokens: 10 ** 7 }, m, 1), /max_tokens/);
  assert.throws(() => prepareChat({ messages: [{ role: "user", content: "x" }], temperature: 3 }, m, 1), /temperature/);
});

test("catalogue ids and manifest roots are well formed", () => {
  for (const m of CATALOG) {
    assert.match(m.id, /^[a-z0-9.-]+\/[a-z0-9.-]+$/);
    for (const x of m.manifests) assert.match(x.root, /^[0-9a-f]{64}$/);
  }
  assert.equal(findModel("Qwen/Qwen3-8B")?.id, "qwen/qwen3-8b");
  assert.equal(findModel("nope"), undefined);
});

test("assembler rebuilds content, reasoning, tool calls and usage", () => {
  const a = new StreamAssembler();
  a.push({ choices: [{ delta: { role: "assistant" } }] });
  a.push({ choices: [{ delta: { reasoning_content: "think" } }] });
  a.push({ choices: [{ delta: { content: "Hel" } }] });
  a.push({ choices: [{ delta: { content: "lo" } }] });
  a.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get", arguments: '{"a"' } }] } }] });
  a.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] }, finish_reason: "tool_calls" }] });
  a.push({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } });
  assert.deepEqual(a.assembled(), { content: "Hello", reasoning: "think", tool_calls: [{ id: "call_1", type: "function", function: { name: "get", arguments: '{"a":1}' } }], finish_reason: "tool_calls" });
  assert.equal(a.usage?.completion_tokens, 7);
  assert.equal(a.empty(), false);
  const c = a.completion("chatcmpl-x", "qwen/qwen3-8b", 1) as { choices: { message: { content: string } }[] };
  assert.equal(c.choices[0]!.message.content, "Hello");
  assert.equal(new StreamAssembler().empty(), true);
});

test("ulids sort by time", () => {
  const a = ulid(1_000);
  const b = ulid(2_000);
  assert.equal(a.length, 26);
  assert.ok(a < b);
});

test("wallet sign-in: challenge, signature, session; tampering fails", async () => {
  const kp = Keypair.generate();
  const wallet = kp.publicKey.toBase58();
  assert.equal(isPubkey(wallet), true);
  assert.equal(isPubkey("nope"), false);
  const ch = await makeChallenge("secret", wallet, "https://app.test");
  // Sign In With Solana field order (Phantom refuses anything else).
  const lines = ch.message.split("\n");
  assert.equal(lines[0], "app.test wants you to sign in with your Solana account:");
  assert.equal(lines[1], wallet);
  assert.deepEqual(lines.slice(5).map((l) => l.split(":")[0]), ["URI", "Version", "Chain ID", "Nonce", "Issued At", "Expiration Time"]);
  assert.equal(lines[5], "URI: https://app.test");
  assert.equal(lines[7], "Chain ID: devnet");
  assert.match(lines[8]!, /^Nonce: [1-9A-HJ-NP-Za-km-z]{8,}$/);
  assert.equal(signinOrigin("http://localhost:4411", undefined, "api.test"), "http://localhost:4411");
  assert.equal(signinOrigin("https://app.test/", "https://app.test", "api.test"), "https://app.test");
  assert.equal(signinOrigin("https://evil.test", "https://app.test", "api.test"), "https://api.test");
  assert.equal(signinOrigin(undefined, "https://app.test", "api.test"), "https://api.test");
  const sig = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), kp.secretKey.slice(0, 32)));
  const good = await verifySignin("secret", { message: ch.message, token: ch.token, signature: sig });
  assert.ok(good.ok);
  assert.equal(good.wallet, wallet);
  // Any encoding of the same signature is the same challenge, so the caller can accept it once.
  const hex = [...ed25519.sign(new TextEncoder().encode(ch.message), kp.secretKey.slice(0, 32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const again = await verifySignin("secret", { message: ch.message, token: ch.token, signature: hex });
  assert.ok(again.ok && again.id === good.id);
  assert.equal((await verifySignin("other", { message: ch.message, token: ch.token, signature: sig })).ok, false);
  assert.equal((await verifySignin("secret", { message: ch.message.replace("Chain ID: devnet", "Chain ID: mainnet"), token: ch.token, signature: sig })).ok, false);
  const other = Keypair.generate();
  const badSig = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), other.secretKey.slice(0, 32)));
  assert.equal((await verifySignin("secret", { message: ch.message, token: ch.token, signature: badSig })).ok, false);
  const late = await verifySignin("secret", { message: ch.message, token: ch.token, signature: sig }, ch.expiresAt + 1);
  assert.equal(late.ok, false);
  const s = await issueSession("secret", wallet);
  assert.equal((await readSession("secret", s.token))?.sub, wallet);
  assert.equal(await readSession("other", s.token), null);
  assert.equal(await readSession("secret", s.token, s.expiresAt + 1), null);
});

test("api keys have the expected shape", () => {
  const k = newApiKey();
  assert.equal(looksLikeApiKey(k), true);
  assert.equal(looksLikeApiKey("sk-abc"), false);
});
