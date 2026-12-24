/** `cusp-node init`, `start` and `status` as an operator runs them, against the mock gateway and a fake engine. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import type { NodeConfig } from "../src/config";
import { FakeEngine } from "./fake-engine";
import { MockGateway } from "./mock-gateway";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "src", "cli.ts");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";

let gw: MockGateway;
let engine: FakeEngine;
let home: string;
/** Run the CLI without blocking this process, which also hosts the mock gateway and the fake engine. */
function run(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const c = spawn(TSX, [CLI, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("exit", (status) => resolve({ status, stdout, stderr }));
  });
}
const cli = (...args: string[]) => run([...args, "--home", home]);

before(async () => {
  gw = new MockGateway();
  await gw.start();
  engine = new FakeEngine({ modelPath: "/models/Qwen3-8B-Q4_K_M.gguf", slots: 3 });
  await engine.start();
  home = mkdtempSync(join(tmpdir(), "cusp-node-cli-"));
});

after(async () => {
  await gw.stop();
  await engine.stop();
});

test("init writes keys and a config mapped to the gateway catalogue", async () => {
  const r = await cli("init", "--api", gw.url, "--engine-url", engine.url, "--status-port", "0");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /engine\s+llama\.cpp b0000-fake/);
  assert.match(r.stdout, /qwen3-8b → qwen\/qwen3-8b int4/);
  assert.match(r.stdout, /capacity\s+3 at once \(llama\.cpp reports 3 parallel slots\)/);
  const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  assert.equal(cfg.models[0]!.manifestRoot, QWEN8B_Q4);
  assert.equal(cfg.models[0]!.engineModel, "qwen3-8b");
  assert.equal(cfg.engine.kind, "llama.cpp");
  assert.equal(statSync(join(home, "receipt-key.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, "authority.json")).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(join(home, "config.json"), "utf8"), /\[\s*\d+\s*,\s*\d+/, "no key material in the config");

  const again = await cli("init", "--api", gw.url, "--engine-url", engine.url);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /pass --force/);
  const key = readFileSync(join(home, "receipt-key.json"), "utf8");
  assert.equal((await cli("init", "--api", gw.url, "--engine-url", engine.url, "--force", "--status-port", "0")).status, 0);
  assert.equal(readFileSync(join(home, "receipt-key.json"), "utf8"), key, "keys survive --force");
});

test("init refuses when nothing maps, and explains --map", async () => {
  const h2 = mkdtempSync(join(tmpdir(), "cusp-node-cli-"));
  const odd = new FakeEngine({ modelPath: "/models/qwen3-8b-Q3_K_M.gguf", modelName: "odd" });
  await odd.start();
  const r = await run(["init", "--api", gw.url, "--engine-url", odd.url, "--home", h2]);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /no catalogue manifest matches/);
  assert.match(r.stderr, /use --map/);
  const m = await run(["init", "--api", gw.url, "--engine-url", odd.url, "--home", h2, "--map", `odd=qwen/qwen3-8b@${QWEN8B_Q4}`, "--status-port", "0"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.stdout, /mapped by the operator/);
  await odd.stop();
});

test("start connects and serves; status reports it; SIGTERM stops cleanly", async () => {
  const child = spawn(TSX, [CLI, "start", "--home", home], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  await gw.waitConnected(15_000);
  const r = await gw.request({ messages: [{ role: "user", content: "hello from the cli test" }] });
  assert.ok(r.check?.ok, out);
  await new Promise((res) => setTimeout(res, 1500));
  const s = await cli("status");
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /node\s+running/);
  assert.match(s.stdout, /gateway\s+http:\/\/127\.0\.0\.1:\d+: connected, provider status active/);
  assert.match(s.stdout, /today\s+1 served/);
  const j = JSON.parse((await cli("status", "--json")).stdout) as { state: { today: { requests: number } } };
  assert.equal(j.state.today.requests, 1);
  child.kill("SIGTERM");
  const code = await new Promise<number | null>((res) => child.on("exit", res));
  assert.equal(code, 0, out);
  assert.match(out, /SIGTERM: stopping/);
  assert.match((await cli("status")).stdout, /node\s+not running/);
  assert.ok(existsSync(join(home, "state.json")));
});
