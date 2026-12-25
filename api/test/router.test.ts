/** Router B (docs/spec.md section 10, "Routing"): expected completion time, prefix-cache affinity, stickiness, SLO. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { estimate } from "../src/routing/expected";
import { cachedTokensFor, PREFIX_BLOCK_CHARS, prefixKeys, promptText, RecentPrefixes, SESSION_DEPTH, sessionKey, sessionKeyOf } from "../src/routing/prefix";
import { effectiveMaxTokens, firstTokenMs, routeEndpoints, type Endpoint } from "../src/routing/route";

const price = { priceIn: 50_000n, priceOut: 150_000n, priceCached: 25_000n };
const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };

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
    capacity: 8,
    inflight: 0,
    ttftP50Ms: 200,
    tpsP50: 40,
    prefillTps: 2000,
    decodeGapMs: 25,
    ...over,
  };
}

const system = "You are a support triage agent. Follow the policy exactly. ".repeat(60);
const ask = (q: string) => [{ role: "system", content: system }, { role: "user", content: q }];

test("prefix keys: shared leading blocks share keys, order matters, model scopes them", async () => {
  const a = await prefixKeys("m", promptText(ask("ticket one")));
  const b = await prefixKeys("m", promptText(ask("ticket two, a different question")));
  assert.ok(a.length >= 4, `expected several depths, got ${a.length}`);
  const shared = a.filter((k) => b.some((x) => x.hash === k.hash)).map((k) => k.depth);
  assert.ok(Math.max(...shared) >= 8, `system prompt of ${system.length} chars should share depth 8, got ${shared}`);
  const swapped = await prefixKeys("m", promptText([{ role: "user", content: "ticket one" }, { role: "system", content: system }]));
  assert.ok(!swapped.some((k) => a.some((x) => x.hash === k.hash)), "reordered messages share no prefix");
  const otherModel = await prefixKeys("n", promptText(ask("ticket one")));
  assert.ok(!otherModel.some((k) => a.some((x) => x.hash === k.hash)), "keys are scoped to the model");
  assert.equal((await prefixKeys("m", "x".repeat(PREFIX_BLOCK_CHARS - 1))).length, 0, "a prompt shorter than one block has no key");
});

test("session keys: prompt_cache_key, then header, then user; scoped to account", async () => {
  assert.equal(sessionKeyOf({ prompt_cache_key: "k", user: "u" }, "h"), "k");
  assert.equal(sessionKeyOf({ user: "u" }, "h"), "h");
  assert.equal(sessionKeyOf({ user: "u" }, undefined), "u");
  assert.equal(sessionKeyOf({}, undefined), null);
  const [x, y] = await Promise.all([sessionKey("acct1", "m", "k"), sessionKey("acct2", "m", "k")]);
  assert.notEqual(x.hash, y.hash);
  assert.equal(x.depth, SESSION_DEPTH);
});

test("recent prefixes in the isolate: the latest node to serve a prefix holds it, deepest depth wins, entries expire", async () => {
  const keys = await prefixKeys("m", promptText(ask("q")));
  const other = await prefixKeys("m", promptText([{ role: "system", content: "another policy entirely. ".repeat(40) }]));
  const r = new RecentPrefixes();
  r.remember("m", keys, "nodeA", 1_000);
  r.remember("m", other, "nodeA", 1_000);
  r.remember("m", keys.slice(0, 2), "nodeB", 1_500);
  const hit = r.lookup("m", keys, 2_000);
  assert.equal(hit.get("nodeA"), keys[keys.length - 1]!.depth, "nodeA still holds the deeper keys");
  assert.equal(hit.get("nodeB"), keys[1]!.depth, "nodeB served the shallow prefix last");
  assert.equal(r.lookup("m", keys, 1_000 + 11 * 60_000).size, 0, "entries expire");
});

test("estimate: cached tokens cut prefill, load slows decode, a full node queues", () => {
  const perf = { capacity: 4, inflight: 0, queued: 0, prefillTps: 2000, decodeGapMs: 20, ttftP50Ms: null, tpsP50: null };
  const cold = estimate(perf, { promptTokens: 4000, cachedTokens: 0, maxTokens: 100 });
  const warm = estimate(perf, { promptTokens: 4000, cachedTokens: 3500, maxTokens: 100 });
  assert.ok(cold.prefillMs - warm.prefillMs > 1500, "3,500 cached tokens at 2,000 tok/s save about 1.75 s");
  const busy = estimate({ ...perf, inflight: 3 }, { promptTokens: 4000, cachedTokens: 0, maxTokens: 100 });
  assert.ok(busy.decodeMs > cold.decodeMs);
  assert.equal(cold.queueMs, 0);
  const full = estimate({ ...perf, inflight: 4, queued: 2 }, { promptTokens: 4000, cachedTokens: 0, maxTokens: 100 });
  assert.ok(full.queueMs > 0 && full.ttftMs > full.prefillMs);
  assert.equal(cachedTokensFor(8, 10_000), (8 * PREFIX_BLOCK_CHARS) / 4);
  assert.equal(cachedTokensFor(SESSION_DEPTH, 1000), 800);
});

const needs = { tools: false, json: false, contextNeeded: 4100, maxTokens: 100, promptTokens: 4000 };

test("routing: a node holding the prefix goes first while its queue does not erase the saving", () => {
  const a = ep({ provider: "A", signer: "a" });
  const b = ep({ provider: "B", signer: "b" });
  const rand = () => 0.01; // the weighted draw alone would pick A
  const warmB = routeEndpoints([a, b], {}, needs, fees, rand, { cachedDepth: new Map([["b", 32]]) });
  assert.equal(warmB.endpoints[0]!.signer, "b");
  assert.ok(warmB.estimates.get("b")!.prefillMs < warmB.estimates.get("a")!.prefillMs);
  // The warm node is nearly full and slow to decode: the saving is gone, so the draw decides.
  const busyB = ep({ provider: "B", signer: "b", inflight: 7, decodeGapMs: 60 });
  const r = routeEndpoints([a, busyB], {}, needs, fees, rand, { cachedDepth: new Map([["b", 4]]) });
  assert.equal(r.endpoints[0]!.signer, "a");
});

test("routing: the session node stays first within its slack", () => {
  const a = ep({ provider: "A", signer: "a" });
  const b = ep({ provider: "B", signer: "b", decodeGapMs: 30 });
  const r = routeEndpoints([a, b], {}, needs, fees, () => 0.01, { cachedDepth: new Map([["b", SESSION_DEPTH]]) });
  assert.equal(r.endpoints[0]!.signer, "b");
});

test("routing: loading and draining nodes are skipped; latency sort uses expected TTFT; SLO is soft", () => {
  const ready = ep({ provider: "A", signer: "a", prefillTps: 500 });
  const fast = ep({ provider: "B", signer: "b", prefillTps: 5000 });
  const loading = ep({ provider: "C", signer: "c", nodeState: "loading" });
  const draining = ep({ provider: "D", signer: "d", nodeState: "draining" });
  const r = routeEndpoints([ready, fast, loading, draining], { sort: "latency" }, needs, fees);
  assert.deepEqual(r.endpoints.map((e) => e.signer), ["b", "a"]);
  assert.equal(r.dropped.loading, 1);
  assert.equal(r.dropped.draining, 1);
  const slo = routeEndpoints([ready, fast], { max_ttft_ms: 2000 }, needs, fees);
  assert.deepEqual(slo.endpoints.map((e) => e.signer), ["b"], "A needs 8 s of prefill");
  const none = routeEndpoints([ready, fast], { max_ttft_ms: 10 }, needs, fees);
  assert.equal(none.endpoints.length, 2, "when nobody meets the target, everyone stays");
});

test("routing: an unset max_tokens defaults to what each endpoint can output; an explicit one larger than that is refused", () => {
  const small = ep({ provider: "W", signer: "w", maxOutput: 4096 });
  const prompt = { tools: false, json: false, maxTokens: 8192, contextNeeded: 100 + 8192, promptTokens: 100 };
  const defaulted = routeEndpoints([small], undefined, { ...prompt, maxTokensDefault: true }, fees);
  assert.deepEqual(defaulted.endpoints.map((e) => e.signer), ["w"]);
  assert.equal(effectiveMaxTokens({ maxTokens: 8192, maxTokensDefault: true }, small), 4096);
  const explicit = routeEndpoints([small], undefined, prompt, fees);
  assert.equal(explicit.endpoints.length, 0);
  assert.equal(explicit.dropped["max output"], 1);
  assert.equal(effectiveMaxTokens({ maxTokens: 512 }, small), 512);
});

test("routing: engine stats: a full KV cache counts as busy, a deeper engine queue ranks lower on latency", () => {
  const prompt = { tools: false, json: false, maxTokens: 256, contextNeeded: 2256, promptTokens: 2000 };
  const full = ep({ provider: "F", signer: "f", kvUsage: 0.99 });
  const unknown = ep({ provider: "U", signer: "u", kvUsage: null });
  const queued = ep({ provider: "Q", signer: "q", queued: 6, capacity: 2, inflight: 1 });
  const idle = ep({ provider: "I", signer: "i", queued: 0, capacity: 2, inflight: 1 });
  const r = routeEndpoints([full, unknown, queued, idle], { sort: "latency" }, prompt, fees);
  assert.equal(r.dropped["at capacity"], 1);
  assert.ok(!r.endpoints.some((e) => e.signer === "f"));
  assert.ok(r.endpoints.findIndex((e) => e.signer === "i") < r.endpoints.findIndex((e) => e.signer === "q"), r.endpoints.map((e) => e.signer).join());
  assert.ok(r.endpoints.some((e) => e.signer === "u"), "unknown KV use is not treated as full");
});

test("routing: busy nodes are a last resort, least loaded first, when nothing is free", () => {
  const prompt = { tools: false, json: false, maxTokens: 256, contextNeeded: 2256, promptTokens: 2000 };
  const fullA = ep({ provider: "A", signer: "a", capacity: 4, inflight: 4 });
  const fullB = ep({ provider: "B", signer: "b", capacity: 4, inflight: 5 });
  const r = routeEndpoints([fullB, fullA], undefined, prompt, fees);
  assert.equal(r.dropped["at capacity"], 2);
  assert.deepEqual(r.endpoints.map((e) => e.signer).sort(), ["a", "b"], "a node read as full may have freed a slot since its last report");
  const free = ep({ provider: "C", signer: "c", capacity: 4, inflight: 1 });
  const s = routeEndpoints([fullA, free], undefined, prompt, fees);
  assert.deepEqual(s.endpoints.map((e) => e.signer), ["c"], "a free node is always preferred");
});

test("routing: the endpoint that starts answering sooner gets most of the traffic, the slower one backs it up", () => {
  const cloud = ep({ provider: "Cloud", signer: "cloud", operator: "cusp", ttftP50Ms: 270 });
  const mac = ep({ provider: "Mac", signer: "mac", operator: "cusp", ttftP50Ms: 1050 });
  const short = { ...needs, contextNeeded: 200, promptTokens: 20 };
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let fast = 0;
  for (let i = 0; i < 2000; i++) {
    const r = routeEndpoints([mac, cloud], {}, short, fees, rand);
    assert.equal(r.endpoints.length, 2, "the other one is still there to fail over to");
    if (r.endpoints[0]!.signer === "cloud") fast++;
  }
  assert.ok(fast > 1800 && fast < 2000, `about 94% to the faster one, got ${fast / 20}%`);
  // Held by the verifier, it gets nothing however fast it is; its backup answers.
  const held = routeEndpoints([mac, { ...cloud, held: "failed verification" }], {}, short, fees, rand);
  assert.deepEqual(held.endpoints.map((e) => e.signer), ["mac"]);
});

test("routing: measured first-token times beat the estimate, and an unmeasured endpoint counts as its peers' middle one", () => {
  const short = { ...needs, contextNeeded: 200, promptTokens: 20 };
  const cold = ep({ provider: "A", signer: "a", ttftP50Ms: 6500, prefillTps: 9000 });
  const quick = ep({ provider: "B", signer: "b", ttftP50Ms: 300, prefillTps: 1000 });
  assert.deepEqual(routeEndpoints([cold, quick], { sort: "latency" }, short, fees).endpoints.map((e) => e.signer), ["b", "a"]);
  const est = routeEndpoints([cold, quick], {}, short, fees).estimates;
  const fresh = ep({ provider: "C", signer: "c", ttftP50Ms: null });
  const first = firstTokenMs([cold, quick, fresh], (e) => est.get(e.signer) ?? est.get("b")!);
  assert.equal(first.get("a"), 6500);
  assert.equal(first.get("c"), 300);
});
