/**
 * The node against the real gateway, locally: `api/` under `wrangler dev` (Workers runtime, Durable Objects, local
 * D1), the real `cusp-node init` and `cusp-node start` as an operator runs them, and paid requests through
 * `/v1/chat/completions` with wallet sign-in and an API key. Every streamed answer's receipt is checked in the client
 * with `verifyReceiptV1` (including the response hash over the text the client received) and the gateway's
 * countersignature. Then: a client abort cancels the engine request, and the node reconnects after the gateway
 * restarts.
 *
 * The engine defaults to the deterministic fake engine (test/fake-engine.ts). Pass CUSP_LIVE_ENGINE=<url> to use a
 * running engine instead (for example llama-server), and CUSP_LIVE_N to change the request count.
 *
 *   npx tsx test/live/api-local.ts /path/to/result.json
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";

import { encodeBase58 } from "@cusp/sdk/base58";
import { receiptV1Hash, verifyCountersignature, verifyReceiptV1, type Countersignature, type SignedReceiptV1, type TimingStatement } from "@cusp/sdk/receipt-v1";
import { verify, type AnswerCheck } from "@cusp/sdk/receipt-verify";
import { run as receiptCli } from "@cusp/sdk/receipt-cli";

import { Assembler } from "../../src/assemble";
import { parsePrometheus } from "../../src/engine-stats";
import type { NodeConfig } from "../../src/config";
import { generateKey } from "../../src/keys";
import { FakeEngine } from "../fake-engine";

const NODE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const API_DIR = join(NODE_DIR, "../api");
const TSX = join(NODE_DIR, "node_modules/.bin/tsx");
const WRANGLER = join(API_DIR, "node_modules/.bin/wrangler");
const PORT = Number(process.env.CUSP_LIVE_PORT ?? 18797);
const BASE = `http://127.0.0.1:${PORT}`;
const N = Number(process.env.CUSP_LIVE_N ?? 100);
/** Requests in flight at once. Keep it below the node's capacity: the gateway's directory counts in-flight work with a lag. */
const CONCURRENCY = Number(process.env.CUSP_LIVE_CONCURRENCY ?? 4);
const OUT = process.argv[2] ?? join(tmpdir(), `cusp-node-api-local-${Date.now()}.json`);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = { startedAt: new Date().toISOString() };
const step = (k: string, v: unknown) => {
  results[k] = v;
  console.log(`✓ ${k}`);
};

async function waitFor(url: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up */
    }
    await sleep(400);
  }
  throw new Error(`timed out waiting for ${url}`);
}

function run(args: string[], cwd = NODE_DIR): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(args[0]!, args.slice(1), { cwd, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("exit", (code) => resolve({ code, out }));
  });
}

interface Meta {
  requestId: string;
  receipt: SignedReceiptV1;
  countersignature: Countersignature;
  timingStatement?: TimingStatement | null;
  costMicro: string;
  tier: string;
  checks: { name: string; ok: boolean }[];
}

/** Stream one chat completion the way an OpenAI SDK would, keeping every chunk the client saw. */
async function chat(key: string, body: Record<string, unknown>, signal?: AbortSignal, onChunk?: (n: number) => void): Promise<{ status: number; asm: Assembler; meta: Meta | null; chunks: number; error?: string }> {
  const res = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ ...body, stream: true }), signal });
  const asm = new Assembler();
  if (!res.ok || !res.body) return { status: res.status, asm, meta: null, chunks: 0, error: await res.text() };
  let meta: Meta | null = null;
  let chunks = 0;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:") || line === "data: [DONE]") continue;
      const c = JSON.parse(line.slice(5)) as Record<string, unknown> & { cusp?: Meta };
      if (c.cusp) meta = c.cusp;
      asm.push(c);
      onChunk?.(++chunks);
    }
  }
  return { status: res.status, asm, meta, chunks };
}

async function main(): Promise<void> {
  const persist = mkdtempSync(join(tmpdir(), "cusp-node-api-"));
  const home = mkdtempSync(join(tmpdir(), "cusp-node-home-"));
  let engineUrl = process.env.CUSP_LIVE_ENGINE ?? "";
  let fake: FakeEngine | null = null;
  if (!engineUrl) {
    fake = new FakeEngine({ delayMs: 2, slots: 4 });
    await fake.start();
    engineUrl = fake.url;
  }
  results.engine = fake ? "fake engine (test/fake-engine.ts)" : engineUrl;

  const gatewaySeed = generateKey().seed;
  const wallet = generateKey();
  const offer = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 };

  const mig = await run([WRANGLER, "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], API_DIR);
  if (mig.code !== 0) throw new Error(`migrations: ${mig.out}`);

  let dev: ChildProcess | null = null;
  let devLog = "";
  const startGateway = async (house: unknown[]) => {
    const vars = { STARTER_CREDIT_MICRO: "2000000", GATEWAY_KEY: hex(gatewaySeed), SESSION_SECRET: hex(generateKey().seed), ADMIN_TOKEN: "local", HOUSE_PROVIDERS: JSON.stringify(house) };
    dev = spawn(WRANGLER, ["dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    dev.stdout?.on("data", (d) => (devLog += d));
    dev.stderr?.on("data", (d) => (devLog += d));
    await waitFor(`${BASE}/`, 90_000);
  };
  const stopGateway = async () => {
    const d = dev as ChildProcess | null;
    if (!d) return;
    const exited = new Promise((r) => d.on("exit", r));
    d.kill("SIGINT");
    await Promise.race([exited, sleep(10_000)]);
    dev = null;
  };

  let nodeProc: ChildProcess | null = null;
  let nodeLog = "";
  try {
    // 1. Gateway up with an empty house list, so `init` can read the real catalogue.
    await startGateway([]);
    const initRun = await run([TSX, "src/cli.ts", "init", "--home", home, "--api", BASE, "--engine-url", engineUrl, "--status-port", "0", "--force"]);
    assert.equal(initRun.code, 0, initRun.out);
    const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
    const signer = (JSON.parse(readFileSync(join(home, "receipt-key.json"), "utf8")) as number[]).slice(32);
    const signerB58 = encodeBase58(Uint8Array.from(signer));
    step("cusp-node init", { output: initRun.out.trim().split("\n"), provider: cfg.provider, signer: signerB58, models: cfg.models.map((m) => ({ id: m.id, manifestRoot: m.manifestRoot, quantization: m.quantization, engineModel: m.engineModel })) });

    // 2. Restart the gateway with this node's provider listed as a house provider with an offer.
    const house = [{ provider: cfg.provider, name: "local-node", operator: "cusp", status: "active", signers: [signerB58], offers: { [cfg.models[0]!.id]: offer } }];
    await stopGateway();
    await startGateway(house);

    // 3. cusp-node start, as a separate process.
    nodeProc = spawn(TSX, ["src/cli.ts", "start", "--home", home], { cwd: NODE_DIR, stdio: ["ignore", "pipe", "pipe"] });
    nodeProc.stdout?.on("data", (d) => (nodeLog += d));
    nodeProc.stderr?.on("data", (d) => (nodeLog += d));
    const model = cfg.models[0]!.id;
    let eps: { data: { name: string; routable: boolean; connected?: boolean }[] } = { data: [] };
    for (let i = 0; i < 60 && !eps.data.some((e) => e.routable); i++) {
      await sleep(500);
      eps = (await (await fetch(`${BASE}/v1/models/${model}/endpoints`)).json()) as typeof eps;
    }
    assert.ok(eps.data.some((e) => e.name === "local-node" && e.routable), `node not routable: ${JSON.stringify(eps)}\n${nodeLog}`);
    step("cusp-node start: connected and routable", { endpoints: eps.data });

    // 4. Wallet sign-in and an API key.
    const ch = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet: wallet.publicKey }) })).json()) as { message: string; token: string };
    const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), wallet.seed));
    const signin = (await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) })).json()) as { session: string };
    const apiKey = ((await (await fetch(`${BASE}/v1/keys`, { method: "POST", headers: { authorization: `Bearer ${signin.session}` }, body: JSON.stringify({ name: "node-live" }) })).json()) as { key: string }).key;

    // 5. N streamed requests, CONCURRENCY at a time; every receipt checked in the client.
    const rows: { i: number; ok: boolean; promptTokens: number; completionTokens: number; costMicro: string; failed: string[] }[] = [];
    let next = 0;
    const worker = async () => {
      while (next < N) {
        const i = next++;
        const r = await chat(apiKey, { model, messages: [{ role: "user", content: `Request ${i}: name ${1 + (i % 7)} colours of the rainbow, one per line. /no_think` }], max_tokens: 24 + (i % 5) * 8, temperature: (i % 3) * 0.4, ...(i % 2 ? { seed: 1000 + i } : {}) });
        assert.equal(r.status, 200, r.error);
        assert.ok(r.meta, `request ${i}: no cusp metadata`);
        const m = r.meta!;
        const v = verifyReceiptV1(m.receipt, { registeredSigners: [signerB58], provider: cfg.provider, model, manifestRoot: cfg.models[0]!.manifestRoot, response: r.asm.assembled() });
        const cs = verifyCountersignature(m.countersignature) && m.countersignature.receiptHash === receiptV1Hash(m.receipt.receipt) && m.countersignature.signer === encodeBase58(ed25519.getPublicKey(gatewaySeed));
        const usage = r.asm.usage;
        const usageOk = !!usage && usage.prompt_tokens === m.receipt.receipt.promptTokens && usage.completion_tokens === m.receipt.receipt.completionTokens;
        const failed = [...v.checks.filter((c) => !c.ok).map((c) => c.name), ...(cs ? [] : ["countersignature"]), ...(usageOk ? [] : ["usage"]), ...(m.tier === "signed" ? [] : [`tier ${m.tier}`])];
        rows.push({ i, ok: failed.length === 0, promptTokens: m.receipt.receipt.promptTokens, completionTokens: m.receipt.receipt.completionTokens, costMicro: m.costMicro, failed });
        if (i === 0) results.sampleReceipt = { requestId: m.requestId, receipt: m.receipt, countersignature: m.countersignature, timingStatement: m.timingStatement, gatewayChecks: m.checks, answer: r.asm.assembled() };
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    const bad = rows.filter((r) => !r.ok);
    assert.equal(bad.length, 0, JSON.stringify(bad.slice(0, 5)));
    step(`${N} streamed requests, every receipt checked in the client`, { n: rows.length, allOk: true, billedMicro: rows.reduce((s, r) => s + BigInt(r.costMicro), 0n).toString(), tokens: rows.reduce((s, r) => s + r.promptTokens + r.completionTokens, 0) });

    // 5b. Signed timing and the public check: the SDK's verify on the answer as the client got it (both clocks), then
    // POST /v1/receipts/verify by id and with the receipt pasted, a tampered paste, and the cusp-receipt CLI.
    {
      const s = results.sampleReceipt as { requestId: string; receipt: SignedReceiptV1; countersignature: Countersignature; timingStatement: TimingStatement | null; answer: unknown };
      const gatewayKey = encodeBase58(ed25519.getPublicKey(gatewaySeed));
      const local = verify({ ...s, provider: cfg.provider, model, tier: "signed" }, s.answer, { registeredSigners: [signerB58], gatewayKey });
      const st = (checks: AnswerCheck[], id: string) => checks.find((c) => c.id === id)?.status;
      assert.equal(local.ok, true, JSON.stringify(local.checks.filter((c) => c.status === "fail")));
      for (const id of ["signature", "registered", "response", "timing", "countersignature", "gateway-timing", "timing-fits"]) assert.equal(st(local.checks, id), "pass", `client verify: ${id}`);
      const byId = (await (await fetch(`${BASE}/v1/receipts/verify`, { method: "POST", body: JSON.stringify({ request_id: s.requestId }) })).json()) as { ok: boolean; checks: AnswerCheck[]; evidence: unknown };
      assert.equal(byId.ok, true, JSON.stringify(byId.checks.filter((c) => c.status === "fail")));
      for (const id of ["signature", "registered", "request", "response", "timing", "gateway-timing", "timing-fits"]) assert.equal(st(byId.checks, id), "pass", `endpoint by id: ${id}`);
      assert.equal(verify(byId.evidence).ok, true, "the endpoint's evidence verifies again in the client");
      const gen = (await (await fetch(`${BASE}/v1/generation?id=${s.requestId}`)).json()) as { timing_statement: TimingStatement | null };
      assert.equal(gen.timing_statement?.receiptHash, receiptV1Hash(s.receipt.receipt), "GET /v1/generation carries the timing statement");
      const pasted = (await (await fetch(`${BASE}/v1/receipts/verify`, { method: "POST", body: JSON.stringify({ receipt: s.receipt, response: s.answer }) })).json()) as { ok: boolean; checks: AnswerCheck[] };
      assert.equal(pasted.ok, true, JSON.stringify(pasted.checks.filter((c) => c.status === "fail")));
      assert.equal(st(pasted.checks, "recorded"), "pass");
      const t = s.receipt.receipt.timing!;
      const forged = { ...s.receipt, receipt: { ...s.receipt.receipt, timing: { ...t, firstTokenAt: t.firstTokenAt! - 5 }, ttftMs: s.receipt.receipt.ttftMs - 5 } };
      const bad = (await (await fetch(`${BASE}/v1/receipts/verify`, { method: "POST", body: JSON.stringify({ receipt: forged }) })).json()) as { ok: boolean; checks: AnswerCheck[] };
      assert.equal(bad.ok, false);
      assert.equal(st(bad.checks, "signature"), "fail");
      assert.equal(st(bad.checks, "recorded"), "fail");
      const cliOut: string[] = [];
      const code = await receiptCli(["verify", s.requestId, "--api", BASE, "--gateway"], (x) => cliOut.push(x));
      assert.equal(code, 0, cliOut.join("\n"));
      results.receiptCheck = { clientVerify: local.checks, endpointById: byId.checks, tamperedPaste: bad.checks.filter((c) => c.status === "fail"), cli: cliOut.join("\n") };
      step("signed timing on both clocks, and the public check by id, by paste and by CLI", { timing: t, gatewayTiming: s.timingStatement, tamperedFails: bad.checks.filter((c) => c.status === "fail").map((c) => c.id) });
    }

    // 6. A client that walks away mid-stream: the gateway sends cancel, the node aborts the engine request.
    if (fake) fake.o.delayMs = 40;
    // A real llama.cpp engine (started with --metrics) shows the cut in its own counters.
    const llama = async () => {
      const r = await fetch(`${engineUrl.replace(/\/+$/, "")}/metrics`).catch(() => null);
      if (!r?.ok) return null;
      const m = parsePrometheus(await r.text());
      return m.has("llamacpp:tokens_predicted_total") ? { predicted: m.get("llamacpp:tokens_predicted_total")!, processing: m.get("llamacpp:requests_processing") ?? 0 } : null;
    };
    const engineBefore = fake ? null : await llama();
    const ac = new AbortController();
    const before = fake?.requests.length ?? 0;
    const aborted = await chat(apiKey, { model, messages: [{ role: "user", content: Array.from({ length: 300 }, (_, k) => `w${k}`).join(" ") }], max_tokens: 400 }, ac.signal, (n) => n >= 5 && ac.abort()).catch((e: Error) => ({ error: e.name }));
    let engineAborted = false;
    for (let i = 0; i < 50 && fake && !engineAborted; i++) {
      await sleep(100);
      const req = fake.requests[before];
      engineAborted = !!req?.aborted;
    }
    if (fake) {
      fake.o.delayMs = 2;
      assert.ok(engineAborted, `engine request not aborted after the client left\n${nodeLog.slice(-2000)}`);
      const sentAtAbort = fake.requests[before]!.chunksSent;
      await sleep(300);
      assert.equal(fake.requests[before]!.chunksSent, sentAtAbort, "generation stopped");
      step("client abort cancels the engine request", { client: (aborted as { error?: string }).error ?? "aborted", engineChunksSent: sentAtAbort, of: 300 });
    }

    if (!fake && engineBefore) {
      await sleep(1500);
      const engineAfter = (await llama())!;
      const generated = engineAfter.predicted - engineBefore.predicted;
      assert.equal(engineAfter.processing, 0, "the engine is no longer generating");
      assert.ok(generated < 400, `the engine generated ${generated} of 400 tokens: the request was not cut`);
      step("client abort cancels the engine request", { client: (aborted as { error?: string }).error ?? "aborted", engineTokensGenerated: generated, of: 400, engineRequestsProcessing: engineAfter.processing });
    }

    // 7. Gateway restart: the node reconnects by itself and serves again.
    await stopGateway();
    await sleep(1500);
    await startGateway(house);
    let again: Awaited<ReturnType<typeof chat>> | null = null;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const e = (await (await fetch(`${BASE}/v1/models/${model}/endpoints`)).json()) as typeof eps;
      if (e.data.some((x) => x.name === "local-node" && x.routable && x.connected !== false)) {
        again = await chat(apiKey, { model, messages: [{ role: "user", content: "after the restart /no_think" }], max_tokens: 16 });
        if (again.status === 200 && again.meta) break;
      }
    }
    assert.ok(again?.meta, `no answer after the gateway restart\n${nodeLog.slice(-2000)}`);
    assert.ok(verifyReceiptV1(again!.meta!.receipt, { response: again!.asm.assembled() }).ok);
    step("node reconnects after the gateway restarts", { reconnectLog: nodeLog.split("\n").filter((l) => /closed|connected to/.test(l)).slice(-4) });

    // 8. What the operator sees.
    const st = await run([TSX, "src/cli.ts", "status", "--home", home]);
    step("cusp-node status", st.out.trim().split("\n"));
    results.ok = true;
  } catch (e) {
    results.ok = false;
    results.error = String((e as Error).stack ?? e);
    results.devLogTail = devLog.slice(-3000);
    results.nodeLogTail = nodeLog.slice(-3000);
    throw e;
  } finally {
    nodeProc?.kill("SIGTERM");
    await stopGateway();
    await fake?.stop();
    results.finishedAt = new Date().toISOString();
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log(`result: ${OUT}`);
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
