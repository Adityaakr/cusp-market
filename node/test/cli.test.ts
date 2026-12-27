/** `cusp-node init`, `start` and `status` as an operator runs them, against the mock gateway and a fake engine. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  assert.match(r.stdout, /memory\s+qwen\/qwen3-8b \(Q4_K_M\)/);
  assert.match(r.stdout, /KV \/ token\s+2 × 36 layers × 8 KV heads × 128 dims × 2 B/);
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

test("init refuses when nothing maps, and explains models publish and --map", async () => {
  const h2 = mkdtempSync(join(tmpdir(), "cusp-node-cli-"));
  const odd = new FakeEngine({ modelPath: "/models/qwen3-8b-Q3_K_M.gguf", modelName: "odd" });
  await odd.start();
  const r = await run(["init", "--api", gw.url, "--engine-url", odd.url, "--home", h2]);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /no catalogue manifest matches/);
  assert.match(r.stdout, /--map <engine-model>=<cusp-id>/);
  assert.match(r.stderr, /cusp-node models publish/);
  const m = await run(["init", "--api", gw.url, "--engine-url", odd.url, "--home", h2, "--map", `odd=qwen/qwen3-8b@${QWEN8B_Q4}`, "--status-port", "0"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.stdout, /mapped by the operator/);
  await odd.stop();
});

test("start connects and serves; status reports it; SIGTERM stops cleanly", async () => {
  gw.storedAdmission = [
    { kind: "admission", id: "a1", at: Date.now(), provider: "x", signer: null, model: "qwen/qwen3-8b", manifestRoot: QWEN8B_Q4, passed: false, checks: [
      { name: "streaming answer and receipt", ok: true, detail: "receipt verifies against the relayed bytes" },
      { name: "canary band", ok: false, detail: "3/12 inside the reference band (p honest = 1.00e-5)" },
    ] },
  ];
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
  assert.match(s.stdout, /admission\s+qwen\/qwen3-8b: FAILED canary band/);
  const j = JSON.parse((await cli("status", "--json")).stdout) as { state: { today: { requests: number } } };
  assert.equal(j.state.today.requests, 1);
  const c = await cli("checks");
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /^FAIL {2}qwen\/qwen3-8b/m);
  assert.match(c.stdout, /ok {4}streaming answer and receipt/);
  assert.match(c.stdout, /FAIL {2}canary band: 3\/12 inside the reference band/);
  assert.match(c.stdout, /fix: answers drift from the reference/);
  child.kill("SIGTERM");
  const code = await new Promise<number | null>((res) => child.on("exit", res));
  assert.equal(code, 0, out);
  assert.match(out, /SIGTERM: draining/);
  assert.match((await cli("status")).stdout, /node\s+not running/);
  assert.ok(existsSync(join(home, "state.json")));
});

test("exit codes and the installer's aliases (--gateway, --engine <url>, $CUSP_HOME)", async () => {
  const bad = await cli("no-such-command");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown command no-such-command/);
  const h2 = mkdtempSync(join(tmpdir(), "cusp-node-alias-"));
  const r = await new Promise<{ status: number | null; stderr: string }>((resolve) => {
    const c = spawn(TSX, [CLI, "init", "--gateway", gw.url, "--engine", engine.url, "--status-port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CUSP_HOME: h2, CUSP_NODE_HOME: "" } });
    let stderr = "";
    c.stderr.on("data", (d) => (stderr += d));
    c.on("exit", (status) => resolve({ status, stderr }));
  });
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(readFileSync(join(h2, "config.json"), "utf8")) as NodeConfig;
  assert.equal(cfg.api, gw.url);
  assert.equal(cfg.engine.url, engine.url);
});

test("login switches the provider authority to an existing wallet and keeps the receipt key", async () => {
  const { generateKey, writeKeyFile } = await import("../src/keys");
  const wallet = generateKey();
  const path = join(mkdtempSync(join(tmpdir(), "cusp-node-wallet-")), "id.json");
  writeKeyFile(path, wallet);
  const before = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  const r = await cli("login", "--keypair", path);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /register this receipt key under the new authority/);
  const after = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  assert.equal(after.provider, wallet.publicKey);
  assert.equal(after.authorityKeyPath, path);
  assert.equal(after.receiptKeyPath, before.receiptKeyPath);
  const w = await cli("login", "--pubkey", generateKey().publicKey);
  assert.equal(w.status, 0, w.stderr);
  assert.match(w.stdout, /watch-only/);
  const wd = await cli("withdraw", "--to", wallet.publicKey);
  assert.equal(wd.status, 1);
  assert.match(wd.stderr, /does not hold the provider authority key/);
});

test("init --expect configures a node before its engine is up, from the pinned catalogue build only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cusp-node-expect-"));
  const down = "http://127.0.0.1:9";
  const r = await run(["init", "--home", dir, "--api", gw.url, "--engine", "vllm", "--engine-url", down, "--expect", "Qwen/Qwen3-8B", "--context", "24576", "--capacity", "6", "--provider", "11111111111111111111111111111111", "--status-port", "0"]);
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(readFileSync(join(dir, "config.json"), "utf8")) as NodeConfig;
  assert.deepEqual({ ...cfg.engine }, { kind: "vllm", url: down, version: null });
  assert.equal(cfg.models[0]!.quantization, "bf16");
  assert.equal(cfg.models[0]!.contextLength, 24_576);
  assert.equal(cfg.capacity, 6);
  assert.equal(cfg.authorityKeyPath, null);
  assert.equal(existsSync(join(dir, "authority.json")), false, "the wallet key never reaches a rented machine");
  const other = await run(["init", "--home", mkdtempSync(join(tmpdir(), "cusp-node-expect-")), "--api", gw.url, "--engine", "vllm", "--engine-url", down, "--expect", "someone/other-model"]);
  assert.equal(other.status, 1);
});

test("a running node takes config changes and restarts in place: login, init --force, bench, a bad edit, restart", async () => {
  const { generateKey } = await import("../src/keys");
  const { configDigest } = await import("../src/reload");
  const h = mkdtempSync(join(tmpdir(), "cusp-node-reload-"));
  const g = new MockGateway();
  await g.start();
  const at = (...args: string[]) => run([...args, "--home", h]);
  const config = () => JSON.parse(readFileSync(join(h, "config.json"), "utf8")) as NodeConfig;
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(ok(), what);
  };
  const usesFile = () => (JSON.parse(readFileSync(join(h, "state.json"), "utf8")) as { configDigest: string }).configDigest === configDigest(join(h, "config.json"));
  assert.equal((await at("init", "--api", g.url, "--engine-url", engine.url, "--status-port", "0")).status, 0);
  assert.equal((await at("restart")).status, 1, "nothing to restart");
  const child = spawn(TSX, [CLI, "start", "--home", h], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  try {
    await g.waitConnected(15_000);
    const signer = g.hello!.signer;

    // login: the command returns once the node is connected under the new authority, with the same key and process.
    const wallet = generateKey().publicKey;
    const l = await at("login", "--pubkey", wallet);
    assert.equal(l.status, 0, l.stderr);
    assert.match(l.stdout, new RegExp(`the running node \\(pid \\d+\\) took the new settings: connected as provider ${wallet}, gateway status active`));
    assert.equal(g.hello!.provider, wallet);
    assert.equal(g.hello!.signer, signer);
    assert.ok((await g.request({ messages: [{ role: "user", content: "after login" }] })).check?.ok, out);

    // init --force with another capacity.
    const f = await at("init", "--force", "--provider", wallet, "--capacity", "2", "--api", g.url, "--engine-url", engine.url, "--status-port", "0");
    assert.equal(f.status, 0, f.stderr);
    assert.match(f.stdout, /took the new settings/);
    assert.doesNotMatch(f.stdout, /next: cusp-node start/);
    assert.equal(g.hello!.node.capacity, 2);

    // A change the connection does not depend on needs no reconnect.
    const hellos = g.hellos.length;
    writeFileSync(join(h, "config.json"), JSON.stringify({ ...config(), rpc: "http://127.0.0.1:1" }));
    await until("the node takes the new file", usesFile);
    assert.equal(g.hellos.length, hellos);

    // An edit that cannot be used is refused with the reason, and the node keeps serving.
    const good = readFileSync(join(h, "config.json"), "utf8");
    writeFileSync(join(h, "config.json"), "{ not json");
    await until("the refusal is logged", () => /cannot be used/.test(out));
    assert.match(out, /the new config cannot be used, still running on the previous one/);
    assert.ok((await g.request({ messages: [{ role: "user", content: "still here" }] })).check?.ok);
    writeFileSync(join(h, "config.json"), good);

    // restart: a new hello from the same process, nothing else changed. Counters carry over.
    await until("the served request is counted", () => /"requests": 2/.test(readFileSync(join(h, "state.json"), "utf8")));
    const r = await at("restart");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`the running node \\(pid \\d+\\) restarted: connected as provider ${wallet}`));
    assert.equal(g.hellos.length, hellos + 1);
    assert.match((await at("status")).stdout, /today\s+2 served/);
    assert.match((await at("start")).stderr, /already running .*cusp-node restart/);
    assert.equal(child.exitCode, null);
  } finally {
    child.kill("SIGTERM");
    await new Promise((res) => child.on("exit", res));
    await g.stop();
  }
  assert.match(out, /SIGTERM: draining/);
});

test("a node from before 0.1.4 is named with its pid instead of a silent success", async () => {
  const { applyConfig, appliedLine } = await import("../src/reload");
  const { nodeHome } = await import("../src/home");
  const h = nodeHome(mkdtempSync(join(tmpdir(), "cusp-node-old-")));
  const old = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(h.state, JSON.stringify({ v: 1, pid: old.pid, version: "0.1.3", startedAt: 1, link: { phase: "connected", status: "active" } }));
  const a = await applyConfig(h);
  assert.deepEqual(a, { kind: "too-old", pid: old.pid, version: "0.1.3" });
  assert.match(appliedLine(a)!, new RegExp(`pid ${old.pid}, version 0\\.1\\.3\\) still uses the old settings.*cusp-node restart`));
  old.kill();
});

test("plan shows the memory math and an engine launch line with the efficiency features on", async () => {
  const { CATALOGUE } = await import("./fixtures/catalogue");
  const { writeFileSync } = await import("node:fs");
  const file = join(mkdtempSync(join(tmpdir(), "cusp-node-cat-")), "catalogue.json");
  writeFileSync(file, JSON.stringify(CATALOGUE));
  const r = await cli("plan", "--catalogue", file, "--engine", "llama.cpp", "--unified", "--ram", "24");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /→ qwen\/qwen3-8b Q4_K_M/);
  assert.match(r.stdout, /KV budget/);
  assert.match(r.stdout, /llama-server -hf Qwen\/Qwen3-8B-GGUF:Q4_K_M .*--flash-attn on/);
  assert.match(r.stdout, /features\s+continuous batching on, chunked prefill no, prefix caching on, FlashAttention on/);
  const j = JSON.parse((await cli("plan", "--catalogue", file, "--engine", "vllm", "--gpu", "RTX 4090:24", "--json")).stdout) as { best: { model: string; manifest: { file: string | null } } | null; preset: { commands: string[] } | null };
  assert.equal(j.best?.manifest.file ?? null, null, "vLLM plans use safetensors builds");
  assert.match(j.preset!.commands[0]!, /--enable-prefix-caching/);
});

test("bench --apply sets capacity from the ramp", async () => {
  const r = await cli("bench", "--max", "2", "--max-tokens", "8", "--apply");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\s+1 streams:/m);
  assert.match(r.stdout, /^capacity\s+\d+ \(/m);
  const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  assert.ok(cfg.capacity >= 1 && cfg.capacity <= 2);
});

test("plan for four PCIe GPUs: replicas, one engine per GPU", async () => {
  const { CATALOGUE } = await import("./fixtures/catalogue");
  const { writeFileSync } = await import("node:fs");
  const file = join(mkdtempSync(join(tmpdir(), "cusp-node-cat-")), "catalogue.json");
  writeFileSync(file, JSON.stringify(CATALOGUE));
  const r = await cli("plan", "--catalogue", file, "--engine", "vllm", "--gpu", "A100:80", "--gpu", "A100:80", "--gpu", "A100:80", "--gpu", "A100:80");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /launch \(4 replicas\)/);
  assert.match(r.stdout, /CUDA_VISIBLE_DEVICES=3 vllm serve/);
  assert.match(r.stdout, /then\s+cusp-node init --engine-url http:\/\/127\.0\.0\.1:8000 .*--engine-url http:\/\/127\.0\.0\.1:8003/);
});

test("version, --version, -v and -V print the version; options alone or an unknown option say so, never undefined", async () => {
  const { NODE_VERSION } = await import("../src/version");
  for (const a of ["version", "--version", "-v", "-V"]) {
    const r = await run([a]);
    assert.deepEqual([r.status, r.stdout.trim()], [0, NODE_VERSION], a);
  }
  const flags = await run(["--json", "--force"]);
  assert.notEqual(flags.status, 0);
  assert.match(flags.stderr, /no command given \(only options: --json --force\); see cusp-node help/);
  const bad = await run(["-x"]);
  assert.match(bad.stderr, /unknown option -x; see cusp-node help/);
  assert.doesNotMatch(flags.stderr + bad.stderr, /undefined/);
});

