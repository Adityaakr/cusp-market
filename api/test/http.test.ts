/** The gateway's edge (src/http.ts), chat validation and sign-in, as the December 2026 security review left them. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { issueSession, readSession, SESSION_TTL_SECS } from "../src/auth/tokens";
import { findModel } from "../src/catalog/models";
import { prepareChat } from "../src/chat/prepare";
import { withoutImpostors } from "../src/directory/endpoints";
import { ApiError } from "../src/errors";
import { allowedOrigin, bearerIs, BoundedCache, clientNetwork, playgroundPage, readBody } from "../src/http";
import { creditable } from "../src/verifier/routes";

const status = (e: unknown) => (e as ApiError).status;

test("a body is cut off at the limit even without a content-length", async () => {
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(1024).fill(97));
    },
  });
  await assert.rejects(readBody(new Request("https://x/", { method: "POST", body: endless, duplex: "half" } as RequestInit), 10_240), (e) => status(e) === 413);
  assert.ok(pulled < 20, `read ${pulled} KB of an endless body`);
  await assert.rejects(readBody(new Request("https://x/", { method: "POST", body: "a", headers: { "content-length": "999999" } }), 100), (e) => status(e) === 413);
  assert.equal(await readBody(new Request("https://x/", { method: "POST", body: "é€" }), 100), "é€");
  assert.equal(await readBody(new Request("https://x/"), 100), "");
});

test("the admin token compares whole, and an unset token admits nobody", async () => {
  assert.equal(await bearerIs("Bearer secret", "secret"), true);
  for (const h of ["Bearer secre", "Bearer secret2", "secret", "", undefined]) assert.equal(await bearerIs(h, "secret"), false, String(h));
  assert.equal(await bearerIs("Bearer ", ""), false);
  assert.equal(await bearerIs("Bearer undefined", undefined), false);
});

test("an IPv6 customer counts as one network", () => {
  assert.equal(clientNetwork("203.0.113.9"), "203.0.113.9");
  assert.equal(clientNetwork("::ffff:203.0.113.9"), "203.0.113.9");
  const a = clientNetwork("2001:db8:1:2:aaaa::1");
  assert.equal(a, "2001:db8:1:2::/64");
  assert.equal(clientNetwork("2001:0DB8:0001:0002:ffff:1:2:3"), a);
  assert.notEqual(clientNetwork("2001:db8:1:3::1"), a);
  assert.equal(clientNetwork("2001:db8::1"), "2001:db8:0:0::/64");
});

test("account routes answer only CUSP's pages; inference and public reads answer any", () => {
  const app = "https://app.example";
  assert.equal(allowedOrigin("/v1/chat/completions", "https://evil.example", app), "*");
  for (const p of ["/v1/auth/verify", "/v1/auth/privy", "/v1/keys", "/v1/keys/abc", "/v1/account", "/v1/account/usage", "/v1/credits/faucet"]) {
    assert.equal(allowedOrigin(p, "https://evil.example", app), null, p);
    assert.equal(allowedOrigin(p, app, app), app);
    assert.equal(allowedOrigin(p, "http://localhost:3000", app), "http://localhost:3000");
    assert.equal(allowedOrigin(p, "http://localhost.evil.example", app), null);
  }
  assert.equal(allowedOrigin("/v1/admin/credits", app, app), null);
});

test("caches stay bounded and forget", () => {
  const c = new BoundedCache<number>(3);
  for (let i = 0; i < 100; i++) c.set(`k${i}`, i, 1000, 0);
  assert.equal(c.size, 3);
  assert.equal(c.get("k99", 0), 99);
  assert.equal(c.get("k99", 1000), undefined);
  assert.equal(c.get("k0", 0), undefined);
});

test("only the playground's own script can run on its page", () => {
  const a = playgroundPage("<html><script>x</script></html>");
  const nonce = /nonce="([^"]+)"/.exec(a.html)![1]!;
  assert.ok(a.csp.includes(`script-src 'nonce-${nonce}'`));
  assert.doesNotMatch(a.csp, /script-src[^;]*unsafe/);
  assert.notEqual(playgroundPage("<script>").html, playgroundPage("<script>").html);
});

test("a session knows when it was issued, so a sign-out can end it", async () => {
  const now = 1_800_000_000;
  const { token } = await issueSession("s", "wallet", now, now * 1000 + 5);
  assert.deepEqual(await readSession("s", token, now + 1), { sub: "wallet", exp: now + SESSION_TTL_SECS, iat: now * 1000 + 5 });
  assert.equal(await readSession("other", token, now + 1), null);
  assert.equal(await readSession("s", token, now + SESSION_TTL_SECS), null);
});

test("a verifier correction returns at most what the request moved", () => {
  assert.equal(creditable("999999999999", "120"), "120");
  assert.equal(creditable("20", "120"), "20");
  for (const bad of ["-5", "1e9", 5, undefined, ""]) assert.equal(creditable(bad, "120"), "0");
});

test("an unregistered node cannot appear beside the provider it names", () => {
  const real = { signer: "a", status: "active" };
  const fake = { signer: "b", status: "unregistered" };
  assert.deepEqual(withoutImpostors([fake, real]), [real]);
  assert.deepEqual(withoutImpostors([fake]), [fake], "a new provider still sees its own unregistered node");
});

const m = findModel("qwen/qwen3-8b")!;
const user = [{ role: "user", content: "hi" }];
/** The label is the field name: stringifying a deeply nested body would itself overflow. */
const bad = (b: object, re: RegExp) => assert.throws(() => prepareChat({ messages: user, ...b }, m, 1), (e) => e instanceof ApiError && e.status === 400 && re.test(e.message), Object.keys(b).join());

test("chat bodies are checked before anything is hashed, billed or sent", () => {
  // These reached BigInt() or a D1 bind before and answered 500.
  bad({ max_tokens: 1.5 }, /max_tokens.*whole number/);
  bad({ seed: 0.5 }, /seed/);
  bad({ top_k: 2.5 }, /top_k/);
  bad({ max_tokens: "10" }, /max_tokens/);
  bad({ messages: [{ role: "root", content: "x" }] }, /role/);
  bad({ messages: [{ role: "user", content: 5 }] }, /content/);
  bad({ stop: Array(17).fill("x") }, /stop/);
  bad({ tool_choice: "whatever" }, /tool_choice/);
  bad({ response_format: { type: "xml" } }, /response_format/);
  bad({ tools: "x" }, /tools must be an array/);
  bad({ tools: [{ type: "function", function: {} }] }, /tools\.0\.function\.name/);
  bad({ provider: { order: "abc" } }, /provider\.order/);
  bad({ provider: { only: [5] } }, /provider\.only/);
  bad({ provider: { sort: "cheapest" } }, /provider\.sort/);
  bad({ provider: "x" }, /provider/);
});

test("an image URL is refused: the engine would fetch it from inside the provider's network", () => {
  bad({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://169.254.169.254/latest/meta-data/" } }] }] }, /content must be a string or an array of text parts/);
  const parts = [{ type: "text", text: "a" }];
  assert.equal(prepareChat({ messages: [{ role: "user", content: parts }] }, m, 1).needs.tools, false);
});

test("deep nesting is refused instead of overflowing the stack", () => {
  const deep = JSON.parse(`${'{"a":'.repeat(50_000)}1${"}".repeat(50_000)}`) as object;
  bad({ tools: [{ type: "function", function: { name: "f", parameters: deep } }] }, /nested/);
  bad({ provider: deep }, /nested/);
});

test("valid requests pass through byte for byte, with OpenAI's optional nulls and extra fields", () => {
  const messages = [
    { role: "system", content: "s", custom: { z: 1, a: 2 } },
    { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c", content: "4" },
  ];
  const tools = [{ type: "function", function: { name: "f", strict: true, parameters: { type: "object", properties: { x: { type: "number" } } } } }];
  const p = prepareChat({ messages, tools, tool_choice: "auto", stop: ["a"], temperature: null, max_tokens: null, n: 1, logit_bias: null, provider: { max_price: { prompt: "0.5" }, min_tier: "signed", order: null } }, m, 1);
  assert.equal(JSON.stringify(p.hashed.messages), JSON.stringify(messages));
  assert.equal(p.hashed.messages, messages);
  assert.equal(p.hashed.tools, tools);
  assert.deepEqual(p.prefs, { max_price: { prompt: 0.5 }, min_tier: "signed" });
  assert.equal(p.needs.maxTokensDefault, true, "no max_tokens: each endpoint clamps the default");
  assert.equal(prepareChat({ messages: user, max_tokens: 5 }, m, 1).needs.maxTokensDefault, false);
});
