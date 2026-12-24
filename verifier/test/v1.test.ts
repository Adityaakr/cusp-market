import { strict as assert } from "node:assert";
import { after, before, test } from "node:test";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient, ReferenceEngine } from "../src/api/client";
import { signVerifierRequest, verifyVerifierRequest, type Report } from "../src/api/contract";
import { runAdmission } from "../src/admission/suite";
import { judgeCase, judgeToolSuite, TOOL_CASES, validateSchema } from "../src/admission/tools";
import { binomCdf, decideBand } from "../src/canary/band";
import { CANARY_POOL } from "../src/canary/prompts";
import { cachedReference } from "../src/canary/runner";
import { recount } from "../src/recount/recount";
import { dayEpoch } from "../src/leaves";
import { scoreEpoch } from "../src/score/window";
import { Store } from "../src/store";
import { Verifier, type EndpointInfo } from "../src/verifier";
import { STUB_MANIFEST, STUB_MODEL, stubGenerate, stubTokenizer, stubUsage } from "./support/stub";
import { keyFor, OFFER, startReference, startTestGateway, type SimProvider, type TestGateway } from "./support/test-gateway";

const tok = stubTokenizer();
const verifierKey = keyFor("verifier");
const providers: SimProvider[] = [
  { provider: publicKeyOf(keyFor("honest")), name: "honest", nodeKey: keyFor("honest node"), variant: "honest", manifestRoot: STUB_MANIFEST },
  { provider: publicKeyOf(keyFor("drifty")), name: "drifty", nodeKey: keyFor("drifty node"), variant: "drifty", manifestRoot: STUB_MANIFEST },
  { provider: publicKeyOf(keyFor("inflater")), name: "inflater", nodeKey: keyFor("inflater node"), variant: "honest", manifestRoot: STUB_MANIFEST, inflate: 0.03 },
  { provider: publicKeyOf(keyFor("substitute")), name: "substitute", nodeKey: keyFor("substitute node"), variant: "substitute", manifestRoot: STUB_MANIFEST },
];

let gw: TestGateway;
let ref: { url: string; close(): Promise<void> };
let v: Verifier;
let client: GatewayClient;
const keys = ["key-a", "key-b", "key-c"];

const info = (p: SimProvider): EndpointInfo => ({ provider: p.provider, model: STUB_MODEL, manifestRoot: p.manifestRoot, signer: publicKeyOf(p.nodeKey), supports: { tools: false, json: false, reasoning: false }, offer: OFFER, capacity: 2, connected: true, status: "probation" });

before(async () => {
  gw = await startTestGateway({ providers, tokenizer: tok, verifierKeys: [publicKeyOf(verifierKey)] });
  keys.forEach((k, i) => gw.keys.set(k, `verifier-buyer-${i}`));
  ref = await startReference(tok);
  client = new GatewayClient(gw.url, verifierKey);
  const store = new Store();
  v = new Verifier({
    gateway: client,
    keys,
    store,
    reference: cachedReference(store, { [STUB_MANIFEST]: new ReferenceEngine(ref.url, "stub") }),
    tokenizer: (m) => (m === STUB_MANIFEST ? Promise.resolve(tok) : undefined),
    listedManifests: (model) => (model === STUB_MODEL ? [STUB_MANIFEST] : []),
  });
});

after(async () => {
  await gw.close();
  await ref.close();
});

test("verifier requests are signed; a stale, foreign or altered request is refused", () => {
  const h = signVerifierRequest(verifierKey, "POST", "/v1/verifier/reports", "{}", 1000);
  const allowed = [publicKeyOf(verifierKey)];
  assert.ok(verifyVerifierRequest(h, "POST", "/v1/verifier/reports", "{}", allowed, 1000).ok);
  assert.ok(!verifyVerifierRequest(h, "POST", "/v1/verifier/reports", "{}", allowed, 1200).ok);
  assert.ok(!verifyVerifierRequest(h, "POST", "/v1/verifier/reports", '{"x":1}', allowed, 1000).ok);
  assert.ok(!verifyVerifierRequest(h, "POST", "/v1/verifier/reports", "{}", ["11111111111111111111111111111111"], 1000).ok);
});

test("recount: a Qwen3-style template with thinking off bills the empty thinking block as prompt, and only then", () => {
  // A tokenizer whose template takes enable_thinking: thinking off adds 4 prompt tokens, as Qwen3's does.
  const qwenLike = {
    hasChatTemplate: true,
    templateText: "{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>\n\n{%- endif %}",
    promptIds: (_m: unknown, extra: Record<string, unknown> = {}) => new Array(20 + (extra.enable_thinking === false ? 4 : 0)).fill(1),
    count: (text: string) => text.split(" ").filter(Boolean).length,
  } as unknown as Parameters<typeof recount>[0];
  const messages = [{ role: "user", content: "hi" }];
  const answer = { content: "one two three", reasoning: null, tool_calls: null, finish_reason: "stop" };
  const off = recount(qwenLike, { requestId: "q1", request: { messages }, response: answer, reported: { prompt: 24, completion: 3, cached: 0 }, billedMicro: 10n, offer: OFFER });
  assert.ok(off.recountable && off.usageOk && off.counted.prompt === 24, "thinking off: the 4-token block is the engine's prompt");
  const on = recount(qwenLike, { requestId: "q2", request: { messages }, response: answer, reported: { prompt: 20, completion: 3, cached: 0 }, billedMicro: 10n, offer: OFFER });
  assert.ok(on.recountable && on.usageOk && on.counted.prompt === 20, "a plain prompt still counts as it is");
  const thought = recount(qwenLike, { requestId: "q3", request: { messages }, response: { ...answer, reasoning: "let me see" }, reported: { prompt: 24, completion: 9, cached: 0 }, billedMicro: 10n, offer: OFFER });
  assert.ok(thought.recountable && thought.counted.prompt === 20, "an answer that reasoned gets no thinking-off prompt");
  const plain = recount({ ...(qwenLike as object), templateText: "{{ messages }}" } as unknown as Parameters<typeof recount>[0], { requestId: "q4", request: { messages }, response: answer, reported: { prompt: 24, completion: 3, cached: 0 }, billedMicro: 10n, offer: OFFER });
  assert.ok(plain.recountable && plain.counted.prompt === 20, "a template without the switch is unchanged");
});

test("recount: /no_think on an engine that thinks bills the empty block it generated, once, and nothing more", () => {
  // Measured on a live Ollama node (Qwen3-8B, 2026-12-25): 94 completion tokens billed for an 89-token answer that
  // stopped by itself, i.e. the answer, the 4-token empty block the engine strips, and the end token.
  const qwenLike = {
    hasChatTemplate: true,
    templateText: "{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>\n\n{%- endif %}",
    promptIds: (_m: unknown, extra: Record<string, unknown> = {}) => new Array(23 + (extra.enable_thinking === false ? 4 : 0)).fill(1),
    count: (text: string) => (text.startsWith("<think>\n\n</think>\n\n") ? 4 : 0) + text.replace("<think>\n\n</think>\n\n", "").split(" ").filter(Boolean).length,
  } as unknown as Parameters<typeof recount>[0];
  const answer = { content: new Array(89).fill("word").join(" "), reasoning: null, tool_calls: null, finish_reason: "stop" };
  const run = (content: string, prompt: number, completion: number, response: Parameters<typeof recount>[1]["response"] = answer) => {
    const r = recount(qwenLike, { requestId: "n", request: { messages: [{ role: "user", content }] }, response, reported: { prompt, completion, cached: 0 }, billedMicro: 10n, offer: OFFER });
    assert.ok(r.recountable);
    return r;
  };
  assert.ok(run("hi\n\n/no_think", 23, 94).usageOk, "the block the engine generated is its usage");
  assert.ok(run("hi\n\n/no_think", 23, 94, { ...answer, reasoning: "" }).usageOk, "an engine may send empty reasoning instead of none");
  assert.ok(!run("hi\n\n/no_think", 23, 95).usageOk, "one token more is over");
  assert.ok(!run("hi", 23, 94).usageOk, "without the switch nothing is allowed for");
  assert.ok(!run("hi\n\n/no_think", 27, 94).usageOk, "a block already counted in the prompt is not counted again");
  assert.equal(run("hi\n\n/no_think", 23, 90).counted.completion, 89, "an engine that does not bill it is counted as it is");
});

test("recount: honest usage passes; usage padded by 3% is cut back and the excess credited", () => {
  const messages = [{ role: "user", content: "the world is good" }];
  const out = stubGenerate("honest", messages, 256);
  const u = stubUsage(tok, messages, out);
  const response = { content: out.words.join(" "), reasoning: null, tool_calls: null, finish_reason: out.finish };
  const honest = recount(tok, { requestId: "r1", request: { messages }, response, reported: { prompt: u.prompt, completion: u.completion, cached: 0 }, billedMicro: 100n, offer: OFFER });
  assert.ok(honest.recountable && honest.usageOk && honest.buyerCreditMicro === 0n);
  const padded = { prompt: Math.ceil(u.prompt * 1.03), completion: Math.ceil(u.completion * 1.03) };
  const price = { priceIn: 50_000n, priceOut: 150_000n };
  const billed = ((BigInt(padded.prompt) * price.priceIn + BigInt(padded.completion) * price.priceOut + 999_999n) / 1_000_000n) * 103n / 100n + 1n;
  const bad = recount(tok, { requestId: "r2", request: { messages }, response, reported: { ...padded, cached: 0 }, billedMicro: billed, offer: OFFER });
  assert.ok(bad.recountable && !bad.usageOk);
  assert.equal(bad.metered.billed.completion, u.completion);
  assert.equal(bad.metered.disallowed.completion, padded.completion - u.completion);
});

test("band: binomial tail and decisions", () => {
  assert.ok(Math.abs(binomCdf(3, 10, 0.5) - 176 / 1024) < 1e-12);
  assert.equal(binomCdf(10, 10, 0.3), 1);
  assert.equal(decideBand(20, 20).verdict, "pass");
  assert.equal(decideBand(5, 10).verdict, "insufficient");
  assert.equal(decideBand(3, 24).verdict, "fail");
  assert.equal(decideBand(0, 9).verdict, "fail", "overwhelming evidence fails before the minimum count");
});

test("tool checks: schema accuracy and trigger agreement", () => {
  assert.deepEqual(validateSchema({ city: "Lisbon", unit: "celsius" }, { type: "object", properties: { city: { type: "string" }, unit: { type: "string", enum: ["celsius", "fahrenheit"] } }, required: ["city"] }), []);
  assert.equal(validateSchema({ unit: "kelvin" }, { type: "object", properties: { unit: { type: "string", enum: ["celsius"] } }, required: ["city"] }).length, 2);
  const mk = (calls: { name: string; args: string }[] | null) => ({ httpStatus: 200, ok: true, error: null, usage: null, cusp: null, headers: {}, ttftMs: 1, latencyMs: 2, tps: null, assembled: { content: null, reasoning: null, tool_calls: calls?.map((c) => ({ id: "1", type: "function", function: { name: c.name, arguments: c.args } })) ?? null, finish_reason: calls ? "tool_calls" : "stop" } });
  const good = TOOL_CASES.map((c) => judgeCase(c, mk(c.expectCall ? [{ name: "get_weather", args: '{"city":"Lisbon"}' }] : null)));
  assert.ok(judgeToolSuite(good, good).checks.every((c) => c.ok));
  const broken = TOOL_CASES.map((c) => judgeCase(c, mk(c.expectCall ? [{ name: "get_weather", args: "{city: Lisbon" }] : null)));
  assert.ok(!judgeToolSuite(broken, good).checks.find((c) => c.name === "tool call schema accuracy")!.ok);
});

test("admission: honest and drifty endpoints pass; the substitute fails the canary band", async () => {
  const res = Object.fromEntries(await Promise.all(providers.map(async (p) => [p.name, await runAdmission(v, client, keys, info(p), [STUB_MANIFEST], { canaries: 12 })] as const)));
  assert.ok(res.honest!.passed, JSON.stringify(res.honest!.checks.filter((c) => !c.ok)));
  assert.ok(res.drifty!.passed, JSON.stringify(res.drifty!.checks.filter((c) => !c.ok)));
  assert.ok(!res.substitute!.passed);
  assert.ok(!res.substitute!.checks.find((c) => c.name === "canary band")!.ok);
  assert.ok(!res.inflater!.checks.find((c) => c.name === "token parity")!.ok, "padding shows in admission's token parity");
});

test("V1 proof: 3% inflation is flagged and every padded answer credited; the substitute loses the audited tier", async () => {
  for (const p of providers) for (let i = 0; i < 30; i++) await v.canary(info(p), "audit");
  // Organic buyers through the feed: the inflater bills them too.
  for (let i = 0; i < 20; i++) gw.keys.set(`org-${i}`, `buyer-${i}`);
  for (let i = 0; i < 40; i++) await client.chat(`org-${i % 20}`, { model: STUB_MODEL, messages: CANARY_POOL[(i * 7) % CANARY_POOL.length]!.messages, max_tokens: 64, temperature: 0.7, provider: { only: [providers[i % 4]!.provider] } });
  const read = await v.ingestFeed();
  assert.ok(read >= 40);

  const verdicts = Object.fromEntries(providers.map((p) => [p.name, v.verdict(info(p))]));
  assert.equal(verdicts.honest!.tier, "audited");
  assert.equal(verdicts.drifty!.tier, "audited");
  assert.ok(verdicts.inflater!.flags.includes("usage_inflation"));
  assert.notEqual(verdicts.inflater!.tier, "audited");
  assert.ok(verdicts.substitute!.flags.includes("canary_band"));
  assert.equal(verdicts.substitute!.band.verdict, "fail");
  assert.notEqual(verdicts.substitute!.tier, "audited");

  const posted = await v.flush();
  assert.ok(posted > 0);
  const got = [...gw.reports.values()];
  const credits = got.filter((r): r is Extract<Report, { kind: "credit" }> => r.kind === "credit");
  assert.ok(credits.length > 0 && credits.every((c) => c.provider === providers[2]!.provider && BigInt(c.buyerMicro) >= 0n));
  assert.ok(credits.some((c) => c.buyer.startsWith("verifier") === false), "organic buyers are credited, not only canary accounts");
  const incidents = got.filter((r) => r.kind === "incident").map((r) => (r as Extract<Report, { kind: "incident" }>).code);
  assert.ok(incidents.includes("usage_inflation") && incidents.includes("canary_band"));
  assert.equal(got.filter((r) => r.kind === "credit" && r.provider !== providers[2]!.provider).length, 0, "honest providers are never credited against");

  // The score reads the same outcomes. One day of ~45 requests leaves every endpoint at the formula floor (newcomers
  // start near zero), but the verification component V already separates them.
  const today = dayEpoch(Date.now());
  const s = Object.fromEntries(scoreEpoch(v.store.outcomes(today - 13, today), today, () => "ok").map((x) => [providers.find((p) => p.provider === x.provider)!.name, x]));
  assert.ok(s.substitute!.V < s.honest!.V && s.inflater!.V < s.honest!.V, JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, x]) => [k, x.V]))));
});

test("operator view and daily score reports: failures carry a next step; leaves prove against the day's root", async () => {
  const { explain } = await import("../src/operator");
  const { verifyProof, fromHex } = await import("../src/merkle");
  const lines = explain([{ name: "token parity", ok: false, detail: "12 of 12" }, { name: "health", ok: true }], ["difr_band"]);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /token parity.*\n.*tokenizer/);
  const adm = v.store.reports("admission").find((r) => r.kind === "admission" && !r.passed);
  assert.ok(adm && adm.kind === "admission" && adm.checks.some((c) => !c.ok && c.fix), "failed admission checks carry fixes");
  const ep = v.store.reports("endpoint").find((r) => r.kind === "endpoint" && r.flags.includes("usage_inflation"));
  assert.ok(ep && ep.kind === "endpoint" && ep.fixes?.usage_inflation);

  const day = v.scoreDay(dayEpoch(Date.now()));
  assert.equal(day.leaves.length, 4);
  for (const l of day.leaves) assert.ok(verifyProof(fromHex(day.root), fromHex(l.hash), l.proof.map((p) => fromHex(p))));
  assert.equal(v.store.reports("score").length, 4);
});
