/** The app's data layer: Merkle proofs, the stream assembler, receipt checks, the API client's sources, the command bar. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { receiptV1Hash } from "@cusp/sdk/receipt-v1";

import { ApiError, CuspApi, priceSplit } from "./api.ts";
import * as fx from "./fixtures/index.ts";
import { matchModel, parseIntent, parsePrice, providerObject } from "./intent.ts";
import { merkleProof, merkleRoot, nodeHash, receiptLeaf, verifyProof } from "./merkle.ts";
import { checkReceipt } from "./receipt.ts";
import { assembleSse, ChatAssembler, SseParser } from "./stream.ts";
import { sortTiers, TIERS, tierInfo } from "./tiers.ts";

const leaves = (n: number) => Array.from({ length: n }, (_, i) => receiptLeaf(i.toString(16).padStart(64, "0")));

test("receipt check: a live anchored receipt, anchor as GET /v1/generation sends it (no leaf), passes the receipts-root check", () => {
  const live = JSON.parse(readFileSync(new URL("./fixtures/live-anchored-generation.json", import.meta.url), "utf8"));
  assert.equal(live.anchor.leaf, undefined, "the gateway sends no leaf");
  const r = checkReceipt({ receipt: live.receipt, countersignature: live.countersignature, expect: { provider: live.provider, model: live.model, requestId: live.id }, anchor: live.anchor });
  const anchor = r.checks.find((c) => c.key === "anchor");
  assert.equal(anchor?.ok, true, anchor?.detail);
  assert.equal(r.checks.find((c) => c.key === "signature")?.ok, true);
  // A proof for another root, or a leaf the gateway sends that disagrees with the receipt, still fails.
  assert.equal(checkReceipt({ receipt: live.receipt, anchor: { ...live.anchor, root: "00".repeat(32) } }).checks.find((c) => c.key === "anchor")?.ok, false);
  assert.equal(checkReceipt({ receipt: live.receipt, anchor: { ...live.anchor, leaf: "11".repeat(32) } }).checks.find((c) => c.key === "anchor")?.ok, false);
});

test("merkle: every leaf proves into the root, for odd and even trees", () => {
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const ls = leaves(n);
    const root = merkleRoot(ls);
    for (const l of ls) assert.ok(verifyProof(l, merkleProof(ls, l), root), `n=${n}`);
  }
});

test("merkle: a forged leaf or a tampered sibling fails", () => {
  const ls = leaves(7);
  const root = merkleRoot(ls);
  const proof = merkleProof(ls, ls[2]!);
  assert.equal(verifyProof(receiptLeaf("ff".repeat(32)), proof, root), false);
  assert.equal(verifyProof(ls[2]!, [receiptLeaf("ee".repeat(32)), ...proof.slice(1)], root), false);
});

test("merkle: node hashing is order independent (min, max)", () => {
  const [a, b] = leaves(2);
  assert.equal(nodeHash(a!, b!), nodeHash(b!, a!));
});

test("sse parser splits events across arbitrary chunk boundaries", () => {
  const body = 'data: {"a":1}\n\ndata: {"b":2}\n\ndata: [DONE]\n\n';
  const p = new SseParser();
  const out: string[] = [];
  for (const ch of body.match(/.{1,5}/gs)!) out.push(...p.push(ch));
  out.push(...p.flush());
  assert.deepEqual(out, ['{"a":1}', '{"b":2}', "[DONE]"]);
});

test("assembler gathers content, reasoning, tool calls by index, usage and the cusp object", () => {
  const a = new ChatAssembler();
  a.push({ choices: [{ delta: { reasoning_content: "think " } }] });
  a.push({ choices: [{ delta: { content: "Hel" } }] });
  a.push({ choices: [{ delta: { content: "lo" } }] });
  a.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "f", arguments: '{"x"' } }] } }] });
  a.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] }, finish_reason: "tool_calls" }] });
  a.push({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 }, cusp: { requestId: "r" } });
  assert.deepEqual(a.assembled(), { content: "Hello", reasoning: "think ", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: '{"x":1}' } }], finish_reason: "tool_calls" });
  assert.equal(a.usage?.completion_tokens, 4);
  assert.equal(a.meta?.requestId, "r");
});

for (const ex of fx.playground) {
  test(`recorded exchange for ${ex.model}: every browser check passes`, () => {
    const a = new ChatAssembler();
    for (const d of ex.chunks) a.pushData(d);
    assert.ok(a.done);
    assert.ok(a.meta);
    const r = checkReceipt({
      receipt: a.meta.receipt,
      countersignature: a.meta.countersignature,
      request: { ...ex.request, seed: null },
      response: a.assembled(),
      expect: { provider: a.meta.provider, model: ex.model, manifestRoot: a.meta.manifestRoot, requestId: a.meta.requestId },
    });
    assert.ok(r.ok, JSON.stringify(r.checks.filter((c) => c.ok === false)));
    assert.equal(r.checks.find((c) => c.key === "request")?.ok, true);
    assert.equal(r.checks.find((c) => c.key === "response")?.ok, true);
  });
}

test("receipt checks catch a changed answer, a changed request and a forged signature", () => {
  const ex = fx.playground[0]!;
  const a = new ChatAssembler();
  for (const d of ex.chunks) a.pushData(d);
  const meta = a.meta!;
  const changed = checkReceipt({ receipt: meta.receipt, countersignature: meta.countersignature, response: { ...a.assembled(), content: `${a.text}!` } });
  assert.equal(changed.checks.find((c) => c.key === "response")?.ok, false);
  const req = checkReceipt({ receipt: meta.receipt, request: { ...ex.request, temperature: 1 } });
  assert.equal(req.checks.find((c) => c.key === "request")?.ok, false);
  const forged = checkReceipt({ receipt: { ...meta.receipt, receipt: { ...meta.receipt.receipt, completionTokens: 1 } }, countersignature: meta.countersignature });
  assert.equal(forged.checks.find((c) => c.key === "signature")?.ok, false);
  assert.equal(forged.checks.find((c) => c.key === "covers")?.ok, false);
  assert.equal(forged.ok, false);
});

test("sample generations with an anchor prove inclusion in their hourly root", () => {
  const anchored = Object.values(fx.generations).filter((g) => g.anchor);
  assert.ok(anchored.length >= 3);
  for (const g of anchored) {
    const r = checkReceipt({ receipt: g.receipt!, countersignature: g.countersignature, anchor: g.anchor });
    assert.equal(r.checks.find((c) => c.key === "anchor")?.ok, true, g.id);
    assert.equal(r.receiptHash, receiptV1Hash(g.receipt!.receipt));
  }
});

test("api client with no gateway serves labelled sample data and refuses writes", async () => {
  const api = new CuspApi(null);
  assert.equal(api.source, "sample");
  const m = await api.models();
  assert.equal(m.source, "sample");
  assert.ok(m.data.some((x) => x.id === "qwen/qwen3-8b"));
  const e = await api.endpoints("qwen/qwen3-8b");
  assert.ok(e.data.data.length >= 2 && e.data.data.every((x) => x.model === "qwen/qwen3-8b" && x.connected));
  const all = await api.endpoints("google/gemma-4-26b-a4b-it", { includeOffline: true });
  assert.ok(all.data.data.some((x) => !x.connected));
  await assert.rejects(api.provider("nope"), (err: unknown) => err instanceof ApiError && err.status === 404);
  assert.throws(() => api.createKey("s", "x"), /live gateway/);
});

test("api client falls back to sample per route only on route_not_found", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async (url: string) => {
      if (String(url).endsWith("/v1/network/ledger")) return new Response(JSON.stringify({ error: { message: "no route", type: "not_found_error", code: "route_not_found" } }), { status: 404 });
      if (String(url).endsWith("/v1/status")) return new Response(JSON.stringify({ error: { message: "boom", type: "server_error", code: "internal" } }), { status: 500 });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;
    const api = new CuspApi("https://gw.example/");
    assert.equal(api.openaiBaseUrl, "https://gw.example/v1");
    assert.equal((await api.networkLedger()).source, "sample");
    assert.deepEqual(await api.models(), { data: [], source: "live" });
    await assert.rejects(api.status(), (err: unknown) => err instanceof ApiError && err.status === 500);
  } finally {
    globalThis.fetch = orig;
  }
});

test("price split: provider, 2% CUSP, 1% model developer, remainder royalty", () => {
  const s = priceSplit("0.1854", "0.18");
  assert.equal(s.provider, 0.18);
  assert.ok(Math.abs(s.cusp - 0.0036) < 1e-12);
  assert.ok(Math.abs(s.developer - 0.0018) < 1e-12);
  assert.equal(s.royalty, 0);
  assert.equal(priceSplit("0.1872", "0.18").royalty, 0.0018);
});

test("every tier says what it does not prove", () => {
  for (const t of TIERS) assert.ok(t.doesNotProve.length > 5 && t.proves.length > 5, t.tier);
  assert.equal(tierInfo("nonsense").tier, "signed");
  assert.deepEqual(sortTiers(["signed", "re-executed", "audited", "signed"]), ["re-executed", "audited", "signed"]);
});

const MODELS = fx.models.map((m) => ({ id: m.id, name: m.name }));

test("command bar: model mentions resolve to catalogue ids", () => {
  assert.equal(matchModel("route Qwen3 8B please", MODELS)?.id, "qwen/qwen3-8b");
  assert.equal(matchModel("qwen3-4b", MODELS)?.id, "qwen/qwen3-4b");
  assert.equal(matchModel("fastest gpt-oss", MODELS)?.id, "openai/gpt-oss-20b");
  assert.equal(matchModel("gemma", MODELS)?.id, "google/gemma-4-26b-a4b-it");
  assert.equal(matchModel("llama", MODELS), null);
});

test("command bar: prices are read per 1M tokens unless marked otherwise", () => {
  assert.equal(parsePrice("under $0.2")?.perM, 0.2);
  assert.equal(parsePrice("below 0.001 usdc per 1k")?.perM, 1);
  assert.equal(parsePrice("max $0.0000002 per token")?.perM, 0.2);
  assert.equal(parsePrice("hello"), null);
});

test("command bar: the owner's examples", () => {
  const r = parseIntent("route Qwen3 8B under $0.2", MODELS);
  assert.equal(r.kind, "route");
  if (r.kind === "route") {
    assert.equal(r.model, "qwen/qwen3-8b");
    assert.deepEqual(providerObject(r), { max_price: { prompt: 0.2, completion: 0.2 } });
    assert.match(r.href, /^\/app\/playground\?model=qwen%2Fqwen3-8b&max=0.2$/);
  }
  const f = parseIntent("fastest audited gpt-oss", MODELS);
  assert.ok(f.kind === "route" && f.sort === "throughput" && f.minTier === "audited");
  assert.deepEqual(parseIntent("show my last receipts", MODELS), { kind: "go", href: "/app/activity", read: "Your requests and their receipts" });
  assert.equal((parseIntent("why did my node fail admission", MODELS) as { href: string }).href, "/app/provider/nodes#admission");
  const id = Object.keys(fx.generations)[0]!;
  assert.deepEqual(parseIntent(`check receipt ${id}`, MODELS), { kind: "receipt", id, href: `/app/receipts/${id}`, read: `Check receipt ${id} in the browser` });
  assert.equal(parseIntent("Qwen3 8B", MODELS).kind, "route");
  assert.equal(parseIntent("xyzzy", MODELS).kind, "none");
});

test("sse helper assembles a recorded body in one call", () => {
  const ex = fx.playground[1]!;
  const a = assembleSse(ex.chunks.map((d) => `data: ${d}\n\n`).join(""));
  assert.ok(a.done && a.meta && a.text.length > 20);
});

test("every receipt field has an inline explanation, in the receipt's own key set", async () => {
  const { RECEIPT_FIELDS, receiptRows } = await import("./receipt-fields.ts");
  const g = Object.values(fx.generations)[0]!;
  const keys = Object.keys(g.receipt!.receipt).sort();
  // Every key a receipt carries is explained; optional keys (queueMs, prefillMs, timing) may be absent from a receipt.
  const optional = ["queueMs", "prefillMs", "timing"];
  for (const k of keys) assert.ok(k in RECEIPT_FIELDS, k);
  for (const k of Object.keys(RECEIPT_FIELDS)) assert.ok(keys.includes(k) || optional.includes(k), k);
  for (const row of receiptRows(g.receipt!.receipt)) assert.ok(row.help.length > 10 && row.value.length > 0, row.key);
});

test("hardware check mirrors the installer's memory rules", async () => {
  const { qualify, modelMemoryGb, guessMachine } = await import("./hardware.ts");
  assert.equal(modelMemoryGb({ kind: "apple", memGb: 16 }), 10);
  assert.equal(modelMemoryGb({ kind: "cpu", memGb: 16 }), 9);
  const mac8 = qualify({ kind: "apple", memGb: 8 });
  assert.equal(mac8.qualifies, false);
  assert.match(mac8.why, /at least 12 GB/);
  const mac16 = qualify({ kind: "apple", memGb: 16 });
  assert.deepEqual(mac16.fits.map((f) => f.id), ["qwen/qwen3-8b"]);
  const g24 = qualify({ kind: "nvidia", memGb: 24 });
  assert.deepEqual(g24.fits.map((f) => `${f.id}:${f.engine}`), ["qwen/qwen3-8b:vllm", "qwen/qwen3-4b:vllm", "openai/gpt-oss-20b:vllm"]);
  assert.equal(qualify({ kind: "nvidia", memGb: 80 }).fits.length, 4);
  const { modelFits } = await import("./hardware.ts");
  const f16 = modelFits({ kind: "apple", memGb: 16 });
  assert.deepEqual(f16.map((f) => [f.id, f.fits, f.needGb, f.moreGb ?? null, f.nvidiaOnly ?? false]), [
    ["qwen/qwen3-8b", true, 8, null, false],
    ["qwen/qwen3-4b", false, 11, 1, false],
    ["openai/gpt-oss-20b", false, 16, 8, false],
    ["google/gemma-4-26b-a4b-it", false, undefined, null, true],
  ]);
  // Each model it fits takes the build qualify() picks, and the 80 GB GPU still needs nothing more.
  assert.deepEqual(modelFits({ kind: "nvidia", memGb: 24 }).filter((f) => f.fits).map((f) => `${f.id}:${f.engine}:${f.needGb}`), ["qwen/qwen3-8b:vllm:22", "qwen/qwen3-4b:vllm:12", "openai/gpt-oss-20b:vllm:20"]);
  assert.equal(modelFits({ kind: "nvidia", memGb: 44 }).find((f) => f.id === "google/gemma-4-26b-a4b-it")?.moreGb, 16);
  assert.equal(modelFits({ kind: "cpu", memGb: 16 }).find((f) => f.id === "qwen/qwen3-4b")?.moreGb, 3);
  // The cloud picker's GPUs and providers are the launcher's own (node/cloud/src/gpus.ts).
  const { CLOUD_GPUS, CLOUD_PROVIDERS } = await import("./hardware.ts");
  const node = await import("../../node/cloud/src/gpus.ts");
  assert.deepEqual(CLOUD_PROVIDERS.map((p) => p.id), [...node.PROVIDERS]);
  for (const g of CLOUD_GPUS) {
    const n = node.GPUS.find((x) => x.id === g.id);
    assert.ok(n, g.id);
    assert.equal(g.memoryGiB, n.memoryGiB, g.id);
    assert.equal(g.label, n.label, g.id);
    assert.deepEqual([...g.providers].sort(), Object.keys(n.names).sort(), g.id);
  }
  assert.equal(guessMachine({ renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)" }), "apple-16");
  assert.equal(guessMachine({ renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)" }), "nvidia-24");
});

test("admission answers parse like the node parses them, latest per model", async () => {
  const { parseAdmission } = await import("./api.ts");
  const base = { provider: "p", signer: null, manifestRoot: "m", checks: [] };
  const r = parseAdmission({ reports: [{ ...base, model: "a", at: 1, passed: false }, { ...base, model: "a", at: 2, passed: true }, { ...base, model: "b", at: 1, passed: true }, { nope: 1 }] });
  assert.deepEqual(r.map((x) => `${x.model}:${x.passed}`), ["a:true", "b:true"]);
  assert.equal(parseAdmission(null).length, 0);
  assert.equal(parseAdmission({ ...base, model: "c", at: 1, passed: true }).length, 1);
  assert.ok(fx.admission.some((a) => !a.passed && a.checks.some((c) => !c.ok && c.fix)), "the sample has a failed check with a fix");
});
