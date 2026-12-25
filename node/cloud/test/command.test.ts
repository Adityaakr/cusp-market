/** The rules that protect the operator's money and keys, whichever provider is used. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

import { NODE_VERSION } from "../../src/version";
import { cloud, readRecord } from "../src/command";
import { PROVIDERS } from "../src/gpus";
import { CLOUDS } from "../src/providers";
import { buildSpec } from "../src/spec";
import { findGpu } from "../src/gpus";
import { sizeFor } from "../src/sizing";
import { mockDeps, WALLET, type Handler } from "./mock";

const env = { RUNPOD_API_KEY: "rp-test-key" };
const offer = (price = 0.89): Handler => (c) => (c.url.includes("/catalog/") ? { json: { gpus: [{ id: "NVIDIA GeForce RTX 4090", price: { secure: price }, availability: "LOW" }] } } : undefined);
const posts = (m: ReturnType<typeof mockDeps>) => m.calls.filter((c) => c.method === "POST").length;
const UP = ["up", "--provider", "runpod", "--gpu", "rtx4090", "--name", "n1"];

test("answering no, or having nobody to ask, spends nothing", async () => {
  for (const answers of [["n"], [""], []]) {
    const m = mockDeps({ env, answers, http: offer() });
    assert.equal(await cloud(UP, m.deps), 1);
    assert.equal(posts(m), 0);
    assert.equal(readRecord(m.deps, "n1"), null);
  }
});

test("--yes needs a price limit, and the limit holds", async () => {
  const m = mockDeps({ env, http: offer() });
  assert.equal(await cloud([...UP, "--yes"], m.deps), 1);
  assert.equal(await cloud([...UP, "--yes", "--max-price", "0.5"], m.deps), 1);
  assert.match(m.output(), /\$0\.89 an hour is above --max-price \$0\.50/);
  assert.equal(posts(m), 0);
});

test("a provider that states no price cannot be used with --yes", async () => {
  const m = mockDeps({ exec: () => ({ stdout: "{}" }) });
  assert.equal(await cloud(["up", "--provider", "gcp", "--gpu", "l4", "--yes", "--max-price", "5"], m.deps), 1);
  assert.equal(m.execs.filter((c) => c.args.includes("create")).length, 0);
});

test("a launch whose answer is lost is kept on record, not retried and not repeated", async () => {
  const m = mockDeps({ env, answers: ["y", "y"], http: (c) => (c.method === "POST" ? "timeout" : offer()(c)) });
  assert.equal(await cloud(UP, m.deps), 1);
  assert.equal(posts(m), 1);
  assert.equal(readRecord(m.deps, "n1")!.state, "launching");
  assert.match(m.output(), /may pay twice/);
  assert.equal(await cloud(UP, m.deps), 1, "the same name is refused while its state is unknown");
  assert.equal(posts(m), 1);
  assert.equal(await cloud(["down", "n1"], m.deps), 1, "nothing to delete without an id, and it says so");
});

test("a refusal is reported without leaking the key, and frees the name", async () => {
  const m = mockDeps({ env, answers: ["y"], http: (c) => (c.method === "POST" ? { status: 402, text: `no credit for Bearer rp-test-key with ${JSON.stringify(c.body.env)}` } : offer()(c)) });
  assert.equal(await cloud(UP, m.deps), 1);
  assert.match(m.output(), /HTTP 402 \(add credit to your account\)/);
  assert.ok(!m.output().includes("rp-test-key"));
  assert.doesNotMatch(m.output(), /\d+,\d+,\d+,\d+/);
  assert.equal(readRecord(m.deps, "n1")!.state, "down");
});

test("--count gives every node its own receipt key, and stops at the first failure", async () => {
  let n = 0;
  const keys = new Set<string>();
  const m = mockDeps({ env, answers: ["y"], http: (c) => (c.method !== "POST" ? offer()(c) : (keys.add(c.body.env.CUSP_RECEIPT_KEY), ++n < 3 ? { status: 201, json: { id: `pod${n}` } } : { status: 400, json: { title: "no capacity" } })) });
  assert.equal(await cloud([...UP, "--count", "4"], m.deps), 1);
  assert.equal(posts(m), 3);
  assert.equal(keys.size, 3);
  assert.deepEqual([1, 2, 3, 4].map((i) => readRecord(m.deps, `n1-${i}`)?.state), ["up", "up", "down", undefined]);
  assert.match(m.output(), /\$3\.56 in total/);
});

test("a price that jumps between nodes stops the launch", async () => {
  let quotes = 0;
  const m = mockDeps({ env, answers: ["y"], http: (c) => (c.method === "POST" ? { status: 201, json: { id: "pod1" } } : offer(quotes++ ? 2 : 0.89)(c)) });
  assert.equal(await cloud([...UP, "--count", "2"], m.deps), 1);
  assert.equal(posts(m), 1);
  assert.match(m.output(), /over 20% above what you confirmed/);
});

test("--dry-run works for every provider with no account, no network and no key made", async () => {
  for (const id of PROVIDERS) {
    const gpu = id === "lambda" ? "a10" : id === "gcp" || id === "modal" || id === "aws" ? "l4" : "rtx4090";
    const m = mockDeps({ wallet: null });
    delete m.deps.ctx.env.CUSP_GPU_IMAGE;
    assert.equal(await cloud(["up", "--provider", id, "--gpu", gpu, "--dry-run"], m.deps), 0, m.output());
    assert.equal(m.calls.length + m.execs.length, 0);
    assert.deepEqual(readdirSync(m.deps.dir), []);
    assert.match(m.output(), /dry run: nothing was sent/);
    assert.ok(m.output().includes(`ghcr.io/adityaakr/cusp-node:${NODE_VERSION}-cuda`), `${id} starts the image of this version`);
    assert.ok(m.output().includes("Qwen/Qwen3-8B") || m.output().includes("openai/gpt-oss-20b"), id);
  }
});

test("bad input is refused before anything is sent", async () => {
  const cases: [string[], RegExp][] = [
    [["up", "--provider", "ibm", "--gpu", "l4"], /--provider must be one of/],
    [["up", "--provider", "runpod", "--gpu", "a100"], /--gpu must be one of/],
    [["up", "--provider", "gcp", "--gpu", "rtx4090", "--dry-run"], /not offered by gcp/],
    [["up", "--provider", "vast", "--gpu", "rtx4090", "--gpus", "2"], /not supported here/],
    [["up", "--provider", "runpod", "--gpu", "rtx4090", "--model", "google/gemma-4-26b-a4b-it"], /do not leave room/],
    [["up", "--provider", "runpod", "--gpu", "rtx4090", "--wallet", "/home/me/id.json"], /not a key file/],
    [["up", "--provider", "runpod", "--gpu", "rtx4090", "--name", "Bad Name"], /--name/],
    [["up", "--provider", "runpod", "--gpu", "rtx4090", "--count", "0"], /--count/],
    [["down", "../../etc"], /no cloud node/],
  ];
  for (const [argv, want] of cases) {
    const m = mockDeps({ env, answers: ["y"], http: offer() });
    assert.equal(await cloud(argv, m.deps), 1, argv.join(" "));
    assert.match(m.output(), want);
    assert.equal(posts(m), 0);
  }
});

test("values that a provider could misread are refused", () => {
  const sizing = sizeFor("qwen/qwen3-8b", findGpu("rtx4090")!);
  const spec = (over: object) => buildSpec({ name: "n1", image: "a/b:1", provider: WALLET, receiptKey: "[1]", sizing, ...over });
  assert.ok(spec({}));
  for (const hfToken of ["hf_x -p 22:22", "hf_x\nEVIL=1", "hf_$(id)", "hf_'x"]) assert.throws(() => spec({ hfToken }), /HF_TOKEN contains/);
  assert.throws(() => spec({ image: "a/b:1 --privileged" }), /not a container image/);
});

test("every provider is documented with where its credential comes from", () => {
  for (const id of PROVIDERS) assert.ok(CLOUDS[id].auth.env || CLOUDS[id].auth.tool);
});
