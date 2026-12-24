import { strict as assert } from "node:assert";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";

import { chat } from "../src/client";
import { DEFAULT_SLO } from "../src/metrics";
import { loadQuality } from "../src/quality";
import { run } from "../src/run";
import { STUB_MODEL, StubEngine, type StubOptions } from "../src/stub-engine";
import { loadTrace, messagesFor, sliceTrace, type CacheMode } from "../src/trace";

const quality = loadQuality();
const doc = (tag: string, salt = "SALT") => messagesFor(quality, { q: "returns-jacket", doc: "returns", tag }, salt);

async function withStub<T>(o: Partial<StubOptions>, f: (e: StubEngine) => Promise<T>): Promise<T> {
  const e = await new StubEngine(quality, o).start();
  try {
    return await f(e);
  } finally {
    await e.stop();
  }
}

async function withServer<T>(h: RequestListener, f: (url: string) => Promise<T>): Promise<T> {
  const s = createServer(h);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  try {
    return await f(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
  } finally {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
}

const call = (url: string, messages: unknown[] = [{ role: "user", content: "x" }], timeoutMs = 5000) => chat({ kind: "engine", url, model: STUB_MODEL }, { messages, maxTokens: 48, seed: 1, timeoutMs });

test("the client times a reply: last token = first token + (N - 1) x mean gap", () =>
  withStub({ gapMs: 5 }, async (e) => {
    const r = await call(e.url, doc("A"));
    assert.equal(r.outcome, "ok");
    const n = r.tokens!.completion;
    assert.ok(n > 5);
    assert.ok(Math.abs(r.client.ttftMs! + (n - 1) * r.client.meanGapMs! - r.client.lastTokenMs!) < 1e-6);
    assert.ok(r.client.meanGapMs! >= 4 && r.client.maxGapMs! >= r.client.p95GapMs!);
    assert.ok(r.client.ttftMs! >= r.node.prefillMs!);
    assert.equal(r.receiptOk, null);
  }));

test("a repeated document is a cache hit; a new salt in front of it is not; copies sent together all miss", () =>
  withStub({}, async (e) => {
    const first = await call(e.url, doc("A"));
    const again = await call(e.url, doc("B"));
    const salted = await call(e.url, doc("C", "TLAS"));
    assert.equal(first.tokens!.cached, 0);
    assert.ok(again.tokens!.cached! > 0.9 * again.tokens!.prompt - 60, `${again.tokens!.cached} of ${again.tokens!.prompt}`);
    assert.equal(salted.tokens!.cached, 0);
  }));

test("requests beyond the slots wait, and the engine reports the wait", () =>
  withStub({ slots: 1 }, async (e) => {
    const rs = await Promise.all(["A", "B", "C"].map((t) => call(e.url, doc(t))));
    const q = rs.map((r) => r.node.queueMs!).sort((a, b) => a - b);
    assert.ok(q[0]! < 20 && q[2]! > q[1]! && q[1]! > 50, q.join(", "));
    assert.match(e.metrics(), /requests_running 0/);
  }));

test("a cancelled request frees its slot", () =>
  withStub({ slots: 1, gapMs: 200 }, async (e) => {
    assert.equal((await call(e.url, doc("A"), 400)).outcome, "timeout");
    e.o.gapMs = 1;
    assert.equal((await call(e.url, doc("B"), 3000)).outcome, "ok");
  }));

test("outcomes: timeout, refusal, rate limit, a broken stream, missing usage and no server", async () => {
  await withStub({ hangRate: 1 }, async (e) => assert.equal((await call(e.url, undefined, 150)).outcome, "timeout"));
  await withStub({ failRate: 1 }, async (e) => assert.equal((await call(e.url)).outcome, "rejected"));
  await withServer((_q, r) => r.writeHead(429).end("slow down"), async (u) => assert.equal((await call(u)).outcome, "rate_limited"));
  const sse = (...chunks: unknown[]): RequestListener => (_q, r) => r.writeHead(200, { "content-type": "text/event-stream" }).end(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n");
  const word = { choices: [{ index: 0, delta: { content: "hi" } }] };
  const stop = { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
  await withServer(sse(word, { error: { message: "boom" } }), async (u) => assert.match((await call(u)).error!, /boom/));
  await withServer(sse(word), async (u) => assert.match((await call(u)).error!, /without a finish reason/));
  await withServer(sse(word, stop), async (u) => assert.match((await call(u)).error!, /no usage/));
  assert.equal((await call("http://127.0.0.1:9")).outcome, "error");
});

test("the gateway client does not accept a reply without a receipt", () =>
  withStub({}, async (e) => {
    const r = await chat({ kind: "gateway", url: e.url, model: STUB_MODEL }, { messages: doc("A"), maxTokens: 48, seed: 1, timeoutMs: 5000 });
    assert.equal(r.outcome, "ok");
    assert.equal(r.receiptOk, false);
  }));

const trace = sliceTrace(loadTrace("smoke"), 7, 11);
const replay = (e: StubEngine, cache: CacheMode, salt?: string) => run({ name: cache, trace, quality, target: { kind: "engine", url: e.url, model: STUB_MODEL }, cache, slo: DEFAULT_SLO, timeoutMs: 5000, metricsUrl: `${e.url}/metrics`, salt });

// Each test has a stub of its own and mostly waits on the trace clock, so they run side by side.
describe("replay", { concurrency: true }, () => {
  test("a replay keeps the trace's times and order, grades every reply, and records engine peaks", () =>
    withStub({}, async (e) => {
      const r = await replay(e, "cold");
      assert.equal(r.requests.length, trace.requests.length);
      assert.deepEqual(r.requests.map((x) => [x.i, x.atMs, x.q]), trace.requests.map((x, i) => [i, x.atMs, x.q]));
      assert.equal(r.summary.correct, trace.requests.length);
      assert.ok(r.wallMs >= trace.requests.at(-1)!.atMs);
      assert.equal(r.engine!.engine, "stub");
      assert.ok(r.engine!.peakRunning! >= 1 && r.engine!.peakKvUse! > 0);
    }));

  test("cold runs do not reuse each other's prefixes, and warm runs are primed", () =>
    withStub({}, async (e) => {
      // Two cold runs at once on one engine: only the salt keeps them apart.
      const [a, b] = await Promise.all([replay(e, "cold"), replay(e, "cold")]);
      const warm = await replay(e, "warm");
      const firstDoc = (r: typeof a) => r.requests.find((x) => x.doc)!.tokens!.cached!;
      assert.equal(firstDoc(a), 0);
      assert.equal(firstDoc(b), 0);
      assert.ok(firstDoc(warm) > 0);
      assert.equal(warm.primed, new Set(trace.requests.map((x) => x.doc).filter(Boolean)).size);
    }));

  test("the stub answers wrongly for the share of questions it is told to", () =>
    withStub({ errorRate: 1 }, async (e) => {
      const r = await replay(e, "none");
      assert.equal(r.summary.outcomes.ok, trace.requests.length);
      assert.equal(r.summary.correct, 0);
      assert.equal(r.summary.goodputRps, 0);
    }));
});
