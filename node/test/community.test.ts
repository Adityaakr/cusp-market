/** Community models in the node: the config entry, what a file's fingerprint is, and `init --community`. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { measureModel } from "../src/bench";
import { communityServed, fingerprint, withCommunity, type CommunityEntry } from "../src/community";
import { announcedModels, type NodeConfig } from "../src/config";
import { FakeEngine } from "./fake-engine";
import { MockGateway } from "./mock-gateway";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const entry = (o: Partial<CommunityEntry> = {}): CommunityEntry => ({
  id: "ada/tiny-27b",
  engineModel: "cusp-tiny-27b:latest",
  fingerprint: sha("weights"),
  quantization: "Q4_K_M",
  contextLength: 8192,
  supports: { tools: false, json: true, reasoning: false },
  community: { name: "Tiny 27B", base: null, architecture: "llama", format: "gguf", file: "tiny.gguf", sizeBytes: 7, measured: { tps: 3.5, ttftMs: 900, memMiB: 100, at: 1 } },
  path: "/models/tiny.gguf",
  ...o,
});

test("the fingerprint is the file's sha256; several files hash as shasum's lines in name order", async () => {
  const d = mkdtempSync(join(tmpdir(), "cusp-fp-"));
  writeFileSync(join(d, "a.gguf"), "one");
  writeFileSync(join(d, "b.gguf"), "two");
  let read = 0;
  assert.equal(await fingerprint([join(d, "a.gguf")], (n) => (read += n)), sha("one"));
  assert.equal(read, 3);
  assert.equal(await fingerprint([join(d, "b.gguf"), join(d, "a.gguf")]), sha(`${sha("one")}  a.gguf\n${sha("two")}  b.gguf\n`));
  await assert.rejects(fingerprint([]), /no weights file/);
});

test("a config entry carries the fingerprint and what buyers see; the local path is never announced", () => {
  const m = communityServed(entry());
  assert.deepEqual([m.id, m.manifestRoot, m.source, m.maxOutput, m.community?.name], ["ada/tiny-27b", sha("weights"), "community", 8192, "Tiny 27B"]);
  const cfg = { capacity: 4, models: [{ id: "qwen/qwen3-8b", manifestRoot: "r", engineModel: "q", source: "catalogue" }] } as unknown as NodeConfig;
  const next = withCommunity(cfg, m);
  assert.deepEqual([next.capacity, next.models.map((x) => x.id)], [1, ["qwen/qwen3-8b", "ada/tiny-27b"]]);
  // Publishing the same file under another name replaces the entry instead of listing it twice.
  assert.deepEqual(withCommunity(next, communityServed(entry({ id: "ada/other" }))).models.map((x) => x.id), ["qwen/qwen3-8b", "ada/other"]);
  const said = JSON.stringify(announcedModels(next));
  assert.match(said, /"community":\{"name":"Tiny 27B"/);
  assert.doesNotMatch(said, /\/models\/|engineModel/);
  let full = cfg;
  for (let i = 0; i < 8; i++) full = withCommunity(full, communityServed(entry({ id: `ada/m${i}`, engineModel: `m${i}`, fingerprint: sha(String(i)) })));
  assert.throws(() => withCommunity(full, m), /at most 8/);
  for (const bad of [{ id: "qwen/mine" }, { id: "no-slash" }, { fingerprint: "zz" }, { contextLength: 0 }]) assert.throws(() => communityServed(entry(bad)));
});

test("measureModel times a real answer, and passes on the engine's reason when it cannot load", async () => {
  const ok = new FakeEngine({ delayMs: 5 });
  await ok.start();
  const m = await measureModel({ url: ok.url, kind: "llama.cpp", engineModel: "qwen3-8b" });
  assert.ok(m.tps > 0 && m.ttftMs >= 0 && m.tokens > 0);
  assert.equal(ok.requests.length, 2, "one request to load it, one timed");
  await ok.stop();
  const slow = new FakeEngine({ delayMs: 400 });
  await slow.start();
  await assert.rejects(measureModel({ url: slow.url, kind: "llama.cpp", engineModel: "qwen3-8b" }, { timeoutMs: 300 }), /no complete answer within/);
  await slow.stop();
  const oom = new FakeEngine({ failStatus: 500 });
  await oom.start();
  await assert.rejects(measureModel({ url: oom.url, kind: "ollama", engineModel: "x" }), /500/);
  await oom.stop();
});

test("init --community serves the model under the provider's name, one request at a time; a later init --force keeps it", async () => {
  const gw = new MockGateway();
  await gw.start();
  const engine = new FakeEngine({ modelPath: "/models/odd.gguf", modelName: "odd", slots: 4 });
  await engine.start();
  const home = mkdtempSync(join(tmpdir(), "cusp-node-community-"));
  const file = join(home, "model.json");
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; out: string }>((resolve) => {
      const c = spawn(join(ROOT, "node_modules", ".bin", "tsx"), [join(ROOT, "src", "cli.ts"), ...args, "--api", gw.url, "--engine-url", engine.url, "--home", home, "--status-port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.stderr.on("data", (d) => (out += d));
      c.on("exit", (status) => resolve({ status, out }));
    });
  const config = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  try {
    writeFileSync(file, JSON.stringify(entry({ engineModel: "not-loaded" })));
    const missing = await run("init", "--community", file);
    assert.notEqual(missing.status, 0);
    assert.match(missing.out, /does not list not-loaded/);
    writeFileSync(file, JSON.stringify(entry({ engineModel: "odd" })));
    const r = await run("init", "--community", file);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /odd → ada\/tiny-27b Q4_K_M .*published by you/);
    assert.deepEqual([config().capacity, config().models.map((m) => m.id)], [1, ["ada/tiny-27b"]]);
    const again = await run("init", "--force");
    assert.equal(again.status, 0, again.out);
    assert.deepEqual(config().models.map((m) => [m.id, m.manifestRoot]), [["ada/tiny-27b", sha("weights")]]);
  } finally {
    await engine.stop();
    await gw.stop();
  }
});
