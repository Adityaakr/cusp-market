/** `/metrics`, `/healthz` and `/readyz` through a loading engine, served and failed requests, and a drain. */
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";

import { generateKey } from "../src/keys";
import { Metrics } from "../src/metrics";
import { runNode } from "../src/runner";
import type { NodeConfig } from "../src/config";
import { FakeEngine } from "./fake-engine";
import { MockGateway } from "./mock-gateway";

const MODEL = "qwen/qwen3-8b";
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `name{labels}` → value. Also checks that every sample line parses. */
function parse(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.trim().split("\n")) {
    if (line.startsWith("#")) continue;
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*(?:\{.*\})?) (-?[\d.e+-]+)$/.exec(line);
    assert.ok(m, `not a Prometheus sample: ${line}`);
    out.set(m[1]!, Number(m[2]));
  }
  return out;
}

test("health endpoints and metrics follow the node", async () => {
  const gw = new MockGateway({ heartbeatMs: 2000 });
  await gw.start();
  const engine = new FakeEngine({ loading: true });
  await engine.start();
  const provider = generateKey().publicKey;
  const port = await freePort();
  const config: NodeConfig = {
    v: 1, api: gw.url, provider, authorityKeyPath: null, receiptKeyPath: "", engine: { kind: "llama.cpp", url: engine.url, version: null }, gpuClass: "test-gpu", capacity: 2, statusPort: 0, rpc: null, createdAt: new Date().toISOString(),
    models: [{ id: MODEL, manifestRoot: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", quantization: "int4", kvCacheDtype: null, contextLength: 32768, maxOutput: 16384, supports: { tools: true, json: true, reasoning: true, logprobs: false }, engineModel: "qwen3-8b", repo: null, commit: null, file: null, source: "catalogue", weightsChecked: null }],
  };
  const node = runNode({ config, receiptKey: generateKey(), home: null, initialBackoffMs: 100, engineCheckMs: 60, loadingCheckMs: 30, healthPort: port });
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
  try {
    await gw.waitConnected();
    assert.equal((await get("/healthz")).status, 200, "alive while loading, so the platform does not restart it");
    assert.equal((await get("/readyz")).status, 503);
    assert.equal(parse(await (await get("/metrics")).text()).get('cusp_node_engine_phase{phase="loading"}'), 1);

    engine.o.loading = false;
    for (let i = 0; i < 60 && (await get("/readyz")).status !== 200; i++) await sleep(50);
    assert.equal((await get("/readyz")).status, 200);
    const ok = await gw.request({ messages: [{ role: "user", content: "count me" }] });
    assert.equal(ok.receipt!.receipt.engineVersion, "b0000-fake", "a version unknown at init is filled in from the engine");
    engine.o.failStatus = 503;
    await gw.request({ messages: [{ role: "user", content: "fail" }] });
    engine.o.failStatus = undefined;

    const res = await get("/metrics");
    assert.match(res.headers.get("content-type")!, /^text\/plain; version=0\.0\.4/);
    const m = parse(await res.text());
    assert.equal(m.get(`cusp_node_requests_total{model="${MODEL}",code="ok"}`), 1);
    assert.equal(m.get(`cusp_node_requests_total{model="${MODEL}",code="engine_error"}`), 1);
    assert.equal(m.get(`cusp_node_tokens_total{model="${MODEL}",kind="completion"}`), ok.receipt!.receipt.completionTokens);
    assert.equal(m.get(`cusp_node_ttft_seconds_bucket{model="${MODEL}",le="+Inf"}`), 1);
    assert.equal(m.get("cusp_node_connected"), 1);
    assert.ok(m.get("cusp_node_window_cache_hit_ratio")! > 0, "the window's cache hits are exported");
    assert.equal(m.get("cusp_node_window_goodput_ratio"), 0.5, "one of two recent requests succeeded within the SLO");
    assert.ok(m.get("cusp_node_cold_start_seconds")! > 0);
    assert.equal((await get("/status")).status, 404, "the detailed status stays on the local port");
  } finally {
    await node.stop();
    await gw.stop();
    await engine.stop();
  }
});

test("histogram buckets are cumulative and label values are escaped", () => {
  const m = new Metrics(['we"ird\\']);
  for (const ttftMs of [40, 90, 700, 400_000]) m.record({ id: "x", model: 'we"ird\\', ok: true, promptTokens: 1, completionTokens: 1, ttftMs, latencyMs: ttftMs });
  const text = m.render({ version: "t", provider: "p", signer: "s", engine: { kind: "vllm", url: "", version: null }, link: { phase: "stopped", connects: 0 }, inflight: 0, capacity: 1, total: { earnedMicro: "1500000", unsettledMicro: "0" } } as never);
  const bucket = (le: string) => Number(new RegExp(`cusp_node_ttft_seconds_bucket\\{model="we\\\\"ird\\\\\\\\",le="${le.replace("+", "\\+")}"\\} (\\d+)`).exec(text)?.[1]);
  assert.deepEqual(["0.05", "0.1", "0.5", "1", "300", "+Inf"].map(bucket), [1, 2, 2, 3, 3, 4]);
  assert.match(text, /^cusp_node_earned_test_usdc 1\.5$/m);
});
