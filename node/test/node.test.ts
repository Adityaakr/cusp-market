/** The node end to end against the mock gateway and a fake engine: hello, serving, receipts, cancel, reconnect. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { StatusFrame } from "@cusp/sdk/node-protocol";
import { receiptTimingProblem } from "@cusp/sdk/receipt-v1";

import type { NodeConfig } from "../src/config";
import { generateKey, type KeyFile } from "../src/keys";
import { runNode, type RunningNode } from "../src/runner";
import { FakeEngine } from "./fake-engine";
import { MockGateway } from "./mock-gateway";

const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

function config(api: string, engineUrl: string, provider: string, capacity = 2): NodeConfig {
  return {
    v: 1,
    api,
    provider,
    authorityKeyPath: null,
    receiptKeyPath: "unused",
    engine: { kind: "llama.cpp", url: engineUrl, version: "b0000-fake" },
    gpuClass: "test-gpu",
    capacity,
    models: [{ id: "qwen/qwen3-8b", manifestRoot: QWEN8B_Q4, quantization: "int4", kvCacheDtype: null, contextLength: 8192, maxOutput: 4096, supports: { tools: true, json: true, reasoning: true, logprobs: false }, engineModel: "qwen3-8b", repo: "Qwen/Qwen3-8B-GGUF", commit: null, file: "Qwen3-8B-Q4_K_M.gguf", source: "catalogue", weightsChecked: null }],
    statusPort: 0,
    rpc: null,
    createdAt: new Date().toISOString(),
  };
}

let gw: MockGateway;
let engine: FakeEngine;
let node: RunningNode;
let key: KeyFile;
let provider: string;

before(async () => {
  gw = new MockGateway({ heartbeatMs: 2000 });
  await gw.start();
  engine = new FakeEngine();
  await engine.start();
  key = generateKey();
  provider = generateKey().publicKey;
  node = runNode({ config: config(gw.url, engine.url, provider), receiptKey: key, home: null, initialBackoffMs: 100, engineCheckMs: 0 });
  await gw.waitConnected();
});

after(async () => {
  await node.stop();
  await gw.stop();
  await engine.stop();
});

test("the node dials out with a signed hello that announces its models", async () => {
  await until(() => node.state().link.phase === "connected", 3000, "welcome");
  const h = gw.hello!;
  assert.equal(h.signer, key.publicKey);
  assert.equal(h.provider, provider);
  assert.equal(h.node.engine, "llama.cpp");
  assert.equal(h.node.capacity, 2);
  assert.deepEqual(h.node.models.map((m) => [m.id, m.manifestRoot]), [["qwen/qwen3-8b", QWEN8B_Q4]]);
  assert.equal((h.node.models[0] as unknown as Record<string, unknown>).engineModel, undefined, "local engine names stay local");
  assert.equal(node.state().link.status, "active");
});

test("streamed requests come back as batched chunks with a receipt the gateway accepts", async () => {
  const r = await gw.request({ messages: [{ role: "user", content: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen" }], max_tokens: 64, temperature: 0.5, seed: 1234 });
  assert.equal(r.error, null);
  assert.ok(r.check?.ok, JSON.stringify(r.check?.checks.filter((c) => !c.ok)));
  assert.equal(r.usageMatches, true);
  assert.ok(r.frames < r.chunks.length, "chunks are batched");
  const rc = r.receipt!.receipt;
  assert.equal(rc.sampling.seed, 1234);
  assert.equal(rc.cachedTokens, 3);
  assert.equal(rc.reasoningTokens, 0);
  assert.equal(rc.engine, "llama.cpp");
  assert.equal(rc.gpuClass, "test-gpu");
  assert.equal(rc.finishReason, "stop");
  assert.ok(rc.latencyMs >= rc.ttftMs);
  assert.equal("queueMs" in rc || "prefillMs" in rc, false, "no engine timings, no ttft parts in the receipt");
  // The node signs when it got the request and sent the first and last token, consistent with ttftMs and latencyMs.
  const t = rc.timing!;
  assert.ok(t && t.firstTokenAt !== null && t.lastTokenAt !== null, "the receipt carries signed timing");
  assert.equal(t.firstTokenAt! - t.receivedAt, rc.ttftMs);
  assert.ok(t.lastTokenAt! >= t.firstTokenAt! && t.lastTokenAt! - t.receivedAt <= rc.latencyMs + 1);
  assert.ok(Math.abs(t.receivedAt - Date.now()) < 60_000);
  assert.equal(receiptTimingProblem(rc), null);
  const sent = engine.requests.at(-1)!.body;
  assert.equal(sent.model, "qwen3-8b", "the engine gets its own model name");
  assert.equal(sent.seed, 1234);
  assert.equal("tools" in sent, false, "unset fields are not forwarded");
  assert.deepEqual(sent.stream_options, { include_usage: true });
});

test("serving metrics: the done frame carries timings, status and /metrics summarise them", async () => {
  const before = gw.doneMetrics.length;
  const r = await gw.request({ messages: [{ role: "user", content: "one two three four five" }] });
  assert.ok(r.check?.ok);
  await until(() => gw.doneMetrics.length > before, 2000, "metrics on done");
  const m = gw.doneMetrics.at(-1) as { ttftMs: number; gapMeanMs: number | null; cachedTokens: number; completionTokens: number };
  assert.ok(m.ttftMs >= 0);
  assert.equal(m.cachedTokens, 3);
  assert.equal(m.completionTokens, r.receipt!.receipt.completionTokens);
  assert.equal(r.receipt!.receipt.cachedTokens, 3, "cache hits are in the signed receipt");
  const w = node.state().window!;
  assert.ok(w.n >= 1 && w.cacheHitRatio !== null);
});

test("tool calls pass through and the receipt covers them", async () => {
  const r = await gw.request({ messages: [{ role: "user", content: "weather?" }], tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }], tool_choice: "auto" });
  assert.ok(r.check?.ok);
  assert.deepEqual(r.assembled.tool_calls, [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }]);
  assert.equal(r.receipt!.receipt.finishReason, "tool_calls");
  assert.ok(Array.isArray(engine.requests.at(-1)!.body.tools));
});

test("concurrent requests up to capacity; beyond it the node says busy", async () => {
  engine.o.delayMs = 20;
  const long = { messages: [{ role: "user", content: "a b c d e f g h i j" }] };
  const rs = [gw.request(long), gw.request(long), gw.request(long)];
  const out = await Promise.all(rs);
  engine.o.delayMs = 0;
  const busy = out.filter((r) => r.error?.code === "node_busy");
  assert.equal(busy.length, 1);
  assert.equal(busy[0]!.error!.retryable, true);
  assert.equal(out.filter((r) => r.check?.ok).length, 2);
});

test("cancel aborts the engine request and frees the slot", async () => {
  engine.o.delayMs = 30;
  const words = Array.from({ length: 200 }, (_, i) => `w${i}`).join(" ");
  let p!: ReturnType<MockGateway["request"]>;
  p = gw.request({ messages: [{ role: "user", content: words }], max_tokens: 400 }, { onChunk: (n) => n >= 3 && gw.cancel(p.id) });
  const r = await p;
  engine.o.delayMs = 0;
  assert.equal(r.error?.code, "cancelled");
  assert.equal(r.receipt, null);
  await until(() => engine.requests.at(-1)!.aborted, 2000, "engine abort");
  const sent = engine.requests.at(-1)!.chunksSent;
  await sleep(150);
  assert.equal(engine.requests.at(-1)!.chunksSent, sent, "generation stopped");
  assert.ok(sent < 200);
  assert.equal(node.server.count, 0);
});

test("deadline, unknown model, engine refusal and missing usage become error frames", async () => {
  engine.o.delayMs = 50;
  const d = await gw.request({ messages: [{ role: "user", content: "a b c d e f g h" }] }, { deadlineMs: 120 });
  engine.o.delayMs = 0;
  assert.equal(d.error?.code, "deadline");

  const m = await gw.request({ model: "qwen/qwen3-4b", messages: [{ role: "user", content: "x" }] });
  assert.equal(m.error?.code, "model_not_served");

  engine.o.failStatus = 400;
  const bad = await gw.request({ messages: [{ role: "user", content: "x" }] });
  assert.equal(bad.error?.code, "engine_bad_request");
  assert.equal(bad.error?.retryable, false);
  engine.o.failStatus = 503;
  const down = await gw.request({ messages: [{ role: "user", content: "x" }] });
  assert.equal(down.error?.code, "engine_error");
  assert.equal(down.error?.retryable, true);
  engine.o.failStatus = undefined;

  engine.o.noUsage = true;
  const nu = await gw.request({ messages: [{ role: "user", content: "x" }] });
  engine.o.noUsage = false;
  assert.equal(nu.error?.code, "engine_no_usage");
  assert.equal(nu.receipt, null, "no receipt without the engine's own usage");

  engine.o.errorAfter = 2;
  const mid = await gw.request({ messages: [{ role: "user", content: "a b c d e" }] });
  engine.o.errorAfter = undefined;
  assert.equal(mid.error?.code, "engine_stream_error");
  assert.equal(mid.error?.retryable, false, "not retryable once chunks were relayed");
});

test("vouchers from the gateway key are kept; others are refused", async () => {
  const channel = generateKey().publicKey;
  gw.sendVoucher(channel, 1500n);
  await until(() => node.vouchers.total() === 1500n, 2000, "voucher");
  gw.sendVoucher(channel, 900n);
  gw.sendVoucher(channel, 9_999n, 0n, generateKey());
  await sleep(100);
  assert.equal(node.vouchers.total(), 1500n);
  gw.sendVoucher(channel, 2100n);
  await until(() => node.vouchers.total() === 2100n, 2000, "second voucher");
  assert.equal(node.state().today.requests > 0, true);
});

test("on reconnect the node pulls the voucher it missed, signed by its receipt key", async () => {
  const channel = generateKey().publicKey;
  gw.storedVoucher = gw.signVoucher(channel, 4200n);
  const pulls = gw.voucherPulls.length;
  gw.kick(4011, "pull test");
  await gw.waitConnected(10_000);
  await until(() => node.vouchers.book.channels[channel]?.latest.cumulative === "4200", 5000, "pulled voucher");
  assert.ok(gw.voucherPulls.slice(pulls).every((p) => p.ok && p.provider === provider));
  gw.storedVoucher = null;
});

test("heartbeats flow, and the node reconnects after the gateway restarts", async () => {
  await until(() => gw.pings > 0, 3000, "ping");
  const port = gw.port;
  const hellosBefore = gw.hellos.length;
  await gw.stop();
  await until(() => node.state().link.phase !== "connected", 3000, "disconnect seen");
  await sleep(300);
  await gw.start(port);
  await gw.waitConnected(10_000);
  assert.equal(gw.hellos.length, hellosBefore + 1);
  assert.notEqual(gw.hellos.at(-1)!.nonce, gw.hellos.at(-2)?.nonce, "a fresh nonce on every hello");
  const r = await gw.request({ messages: [{ role: "user", content: "back again" }] });
  assert.ok(r.check?.ok);
  assert.ok(node.state().link.connects >= 2);
});

test("in-flight requests are aborted when the link drops", async () => {
  engine.o.delayMs = 40;
  const seen = engine.requests.length;
  const p = gw.request({ messages: [{ role: "user", content: Array.from({ length: 100 }, (_, i) => `x${i}`).join(" ") }] });
  await until(() => engine.requests.length > seen && engine.requests.at(-1)!.chunksSent > 2, 3000, "streaming");
  gw.kick();
  const r = await p;
  engine.o.delayMs = 0;
  assert.equal(r.error?.code, "node_disconnected");
  await until(() => engine.requests.at(-1)!.aborted, 3000, "engine abort after link drop");
  await gw.waitConnected(10_000);
});

test("graceful drain: models withdrawn, new requests refused, in-flight ones finish", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const e = new FakeEngine({ delayMs: 15 });
  await e.start();
  const n = runNode({ config: config(g.url, e.url, provider), receiptKey: generateKey(), home: null, initialBackoffMs: 100, engineCheckMs: 0 });
  try {
    await g.waitConnected();
    const words = Array.from({ length: 40 }, (_, i) => `d${i}`).join(" ");
    const inflight = g.request({ messages: [{ role: "user", content: words }], max_tokens: 60 });
    await until(() => e.requests.length > 0 && e.requests.at(-1)!.chunksSent > 2, 3000, "streaming");
    const statuses = g.statusFrames.length;
    const drained = n.drain(10_000);
    await until(() => g.statusFrames.slice(statuses).some((f) => f.t === "status" && f.capacity === 0 && Array.isArray(f.models) && f.models.length === 0), 2000, "withdrawal status frame");
    const refused = await g.request({ messages: [{ role: "user", content: "late" }] });
    assert.equal(refused.error?.code, "node_draining");
    assert.equal(refused.error?.retryable, true);
    const done = await inflight;
    assert.ok(done.check?.ok, "the in-flight request completed with a valid receipt");
    assert.equal(await drained, 0, "nothing was cut off");
    assert.equal(n.state().link.phase, "stopped");
  } finally {
    await n.stop();
    await g.stop();
    await e.stop();
  }
});

test("a node whose engine is still loading says so, serves nothing, then announces its models with the cold-start time", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const e = new FakeEngine({ loading: true });
  await e.start();
  const n = runNode({ config: config(g.url, e.url, provider), receiptKey: generateKey(), home: null, initialBackoffMs: 100, engineCheckMs: 60, loadingCheckMs: 30, bootAt: Date.now() - 5_000 });
  const lastLoad = () => g.statusFrames.flatMap((f) => (f.t === "status" && f.load ? [f] : [])).at(-1);
  try {
    await g.waitConnected();
    const hello = g.hello!.node;
    assert.deepEqual(hello.models, [], "nothing is announced as servable, so a gateway that ignores `load` is safe too");
    assert.equal(hello.load?.phase, "loading");
    assert.equal(hello.load?.coldStartMs, null);
    assert.deepEqual(hello.load?.pending.map((m) => m.id), ["qwen/qwen3-8b"]);

    e.o.loading = false;
    await until(() => lastLoad()?.load?.phase === "ready", 3000, "ready");
    const ready = lastLoad()!;
    assert.deepEqual(ready.models?.map((m) => m.id), ["qwen/qwen3-8b"]);
    assert.deepEqual(ready.load!.pending, []);
    assert.ok(ready.load!.coldStartMs! >= 5_000, "cold start counts from boot, not from the node process");
    assert.ok((await g.request({ messages: [{ role: "user", content: "warm" }] })).check?.ok);

    e.o.loading = true;
    await until(() => lastLoad()?.load?.phase === "loading", 3000, "engine restart");
    assert.deepEqual(lastLoad()!.models, [], "an engine that goes away withdraws the models");
  } finally {
    await n.stop();
    await g.stop();
    await e.stop();
  }
});

test("a request that fails on a dead engine withdraws the models at once, not at the next check", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const e = new FakeEngine();
  await e.start();
  const n = runNode({ config: config(g.url, e.url, provider), receiptKey: generateKey(), home: null, initialBackoffMs: 100, engineCheckMs: 60_000, loadingCheckMs: 30 });
  try {
    await g.waitConnected();
    e.o.loading = true;
    const failed = await Promise.all([1, 2].map(() => g.request({ messages: [{ role: "user", content: "x" }] })));
    assert.ok(failed.every((r) => r.error?.retryable));
    await until(() => g.statusFrames.some((f) => f.t === "status" && f.load?.phase === "loading" && f.models?.length === 0), 2000, "withdrawal");
    e.o.loading = false;
    await until(() => n.state().load?.phase === "ready", 2000, "announced again");
  } finally {
    await n.stop();
    await g.stop();
    await e.stop();
  }
});

test("replicas: requests go to the least busy engine; a dead replica is routed around and capacity shrinks", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const a = new FakeEngine({ delayMs: 10 });
  const b = new FakeEngine({ delayMs: 10 });
  await a.start();
  await b.start();
  const cfg = config(g.url, a.url, provider, 4);
  cfg.engine.replicas = [a.url, b.url];
  const n = runNode({ config: cfg, receiptKey: generateKey(), home: null, initialBackoffMs: 100, engineCheckMs: 150 });
  try {
    await g.waitConnected();
    const words = Array.from({ length: 20 }, (_, i) => `r${i}`).join(" ");
    const rs = await Promise.all([0, 1, 2, 3].map(() => g.request({ messages: [{ role: "user", content: words }] })));
    assert.ok(rs.every((r) => r.check?.ok));
    assert.equal(a.requests.length, 2, "two on each replica");
    assert.equal(b.requests.length, 2);
    await b.stop();
    const statuses = g.statusFrames.length;
    await until(() => g.statusFrames.slice(statuses).some((f) => f.t === "status" && f.capacity === 2), 3000, "capacity halved");
    const more = await Promise.all([0, 1].map(() => g.request({ messages: [{ role: "user", content: "after the replica died" }] })));
    assert.ok(more.every((r) => r.check?.ok));
    assert.equal(a.requests.length, 4, "everything went to the live replica");
  } finally {
    await n.stop();
    await g.stop();
    await a.stop();
  }
});

test("llama.cpp timings fill the receipt's prefillMs and queueMs, and the gateway accepts the signature", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const e = new FakeEngine({ delayMs: 5, timings: { prompt_ms: 0.4, predicted_per_token_ms: 0.2 } });
  await e.start();
  const n = runNode({ config: config(g.url, e.url, provider), receiptKey: key, home: null, initialBackoffMs: 100, engineCheckMs: 0 });
  try {
    await g.waitConnected();
    const r = await g.request({ messages: [{ role: "user", content: "one two three" }] });
    assert.ok(r.check?.ok, JSON.stringify(r.check?.checks.filter((c) => !c.ok)));
    const rc = r.receipt!.receipt;
    assert.equal(rc.prefillMs, 0, "prompt_ms rounded");
    assert.equal(typeof rc.queueMs, "number");
    assert.ok(rc.queueMs! + rc.prefillMs! <= rc.ttftMs);
  } finally {
    await n.stop();
    await g.stop();
    await e.stop();
  }
});

test("status frames carry the engine's own load gauges (unsigned stats) from its /metrics", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const e = new FakeEngine({ delayMs: 5 });
  await e.start();
  const n = runNode({ config: config(g.url, e.url, provider), receiptKey: key, home: null, initialBackoffMs: 100, engineCheckMs: 200, engineStatsMs: 100 });
  try {
    await g.waitConnected();
    await until(() => g.statusFrames.some((f) => f.t === "status" && !!f.stats), 5000, "a status frame with stats");
    const st = (g.statusFrames.find((f) => f.t === "status" && !!f.stats) as StatusFrame).stats!;
    assert.equal(st.waiting, 0);
    assert.equal(st.kvUsage, 0.25);
    assert.equal(n.state().engineStats?.kvUsage, 0.25);
  } finally {
    await n.stop();
    await g.stop();
    await e.stop();
  }
});
