import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { backupKeys, isInstallCommand } from "../src/commands";
import { findEngines, probeEngine, type Fetch } from "../src/engines";
import { formatProgress, normalizeHost, pullModel } from "../src/ollama";
import { base58, keypairPublicKey, parseJsonOut, readIdentity } from "../src/nodecli";
import { launchdPlist, systemdUnit, type ServiceSpec } from "../src/service";

/** A fetch that answers from a table of URL → JSON (or a function for streams). */
function fakeFetch(routes: Record<string, unknown | ((init?: RequestInit) => Response)>): Fetch {
  return async (url, init) => {
    const r = routes[url];
    if (r === undefined) throw new TypeError(`fetch failed: ${url}`);
    if (typeof r === "function") return (r as (i?: RequestInit) => Response)(init);
    return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("engine probe: Ollama by its version API, llama-server by /props, a bare OpenAI server as generic", async () => {
  const f = fakeFetch({
    "http://127.0.0.1:11434/api/version": { version: "0.40.25" },
    "http://127.0.0.1:11434/api/tags": { models: [{ name: "qwen3:8b" }] },
    "http://127.0.0.1:8080/v1/models": { data: [{ id: "qwen3-8b-q4_k_m.gguf" }] },
    "http://127.0.0.1:8080/props": { build_info: "b6000-abc" },
  });
  const found = await findEngines(f);
  assert.deepEqual(found, [
    { engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: ["qwen3:8b"] },
    { engine: "llama.cpp", url: "http://127.0.0.1:8080", version: "b6000-abc", models: ["qwen3-8b-q4_k_m.gguf"] },
  ]);
  const mlx = await probeEngine(fakeFetch({ "http://127.0.0.1:8080/v1/models": { data: [{ id: "mlx-community/Qwen3-8B-4bit" }] } }), "llama.cpp", "http://127.0.0.1:8080/v1/");
  assert.equal(mlx?.engine, "openai");
  assert.equal(mlx?.url, "http://127.0.0.1:8080");
});

test("OLLAMA_HOST forms normalise to a URL", () => {
  assert.equal(normalizeHost("0.0.0.0:11434"), "http://127.0.0.1:11434");
  assert.equal(normalizeHost("http://gpu-box:11434/"), "http://gpu-box:11434");
});

test("ollama pull reads the NDJSON stream to success and fails on an error line", async () => {
  const lines = [
    { status: "pulling manifest" },
    { status: "pulling 3f2a9c1d7e4b5a6c8d9e", total: 5_200_000_000, completed: 1_300_000_000 },
    { status: "verifying sha256 digest" },
    { status: "success" },
  ];
  const stream = (ls: unknown[]) => () =>
    new Response(new ReadableStream({ start(c) { const e = new TextEncoder(); for (const l of ls) c.enqueue(e.encode(JSON.stringify(l) + "\n")); c.close(); } }));
  const seen: string[] = [];
  await pullModel("qwen3:8b", (p) => seen.push(p.status), fakeFetch({ "http://x/api/pull": stream(lines) }), "http://x");
  assert.deepEqual(seen.at(-1), "success");
  await assert.rejects(pullModel("nope", () => {}, fakeFetch({ "http://x/api/pull": stream([{ error: "pull model manifest: file does not exist" }]) }), "http://x"), /does not exist/);
  await assert.rejects(pullModel("cut", () => {}, fakeFetch({ "http://x/api/pull": stream([{ status: "pulling manifest" }]) }), "http://x"), /stream ended/);
  assert.equal(formatProgress(lines[1]), "pulling 3f2a9c1d7e4b  1.3 GB / 5.2 GB  25%");
});

const spec: ServiceSpec = { bin: "/Users/a b/.cusp/bin/cusp-node", home: "/Users/a b/.cusp/node", logDir: "/Users/a b/.cusp/node/logs", env: { CUSP_NODE_HOME: "/Users/a b/.cusp/node", CUSP_API: "https://api.example/?x=1&y=2" } };

test("launchd plist runs `cusp-node start` with the env, escaped, and waits out the drain on stop", () => {
  const p = launchdPlist(spec);
  assert.match(p, /<string>\/Users\/a b\/\.cusp\/bin\/cusp-node<\/string>\n {4}<string>start<\/string>\n {4}<string>--drain-timeout<\/string>\n {4}<string>30<\/string>/);
  assert.match(p, /<string>https:\/\/api\.example\/\?x=1&amp;y=2<\/string>/);
  assert.match(p, /<key>ExitTimeOut<\/key>\n {2}<integer>45<\/integer>/);
  assert.match(launchdPlist({ ...spec, drainSeconds: 120 }), /<key>ExitTimeOut<\/key>\n {2}<integer>135<\/integer>/);
  assert.match(p, /<key>RunAtLoad<\/key>\n {2}<true\/>/);
  assert.match(p, /<key>SuccessfulExit<\/key>\n {4}<false\/>/);
});

test("systemd unit quotes paths with spaces and escapes $ and %", () => {
  const u = systemdUnit({ ...spec, env: { CUSP_NODE_HOME: "/home/u/.cusp/node", WEIRD: "a$b%c" }, prefixArgs: ["/repo/node/src/cli.ts"] });
  assert.match(u, /^ExecStart="\/Users\/a b\/\.cusp\/bin\/cusp-node" "\/repo\/node\/src\/cli\.ts" "start" "--drain-timeout" "30"$/m);
  assert.match(u, /^KillSignal=SIGTERM$/m);
  assert.match(u, /^TimeoutStopSec=45$/m);
  assert.match(u, /^Environment="WEIRD=a\$\$b%%c"$/m);
  assert.match(u, /^Restart=on-failure$/m);
  assert.match(u, /^WantedBy=default\.target$/m);
});

test("backup copies key files owner-only and skips logs", () => {
  const home = mkdtempSync(join(tmpdir(), "cusp-home-"));
  writeFileSync(join(home, "receipt-key.json"), "[1,2,3]");
  writeFileSync(join(home, "config.json"), "{}");
  mkdirSync(join(home, "logs"));
  writeFileSync(join(home, "logs", "node.log"), "x");
  const out = join(mkdtempSync(join(tmpdir(), "cusp-bak-")), "b");
  assert.deepEqual(backupKeys(home, out).sort(), ["config.json", "receipt-key.json"]);
  assert.deepEqual(readdirSync(out).sort(), ["config.json", "receipt-key.json"]);
  assert.equal(statSync(out).mode & 0o777, 0o700);
  assert.equal(statSync(join(out, "receipt-key.json")).mode & 0o777, 0o600);
  assert.throws(() => backupKeys(join(home, "missing"), out), /run cusp-node init/);
});

test("install commands and JSON output parsing", () => {
  assert.ok(isInstallCommand("quickstart"));
  assert.ok(!isInstallCommand("start"));
  assert.deepEqual(parseJsonOut<{ a: number }>('cusp-node 0.1.0\n{"a":1}\n'), { a: 1 });
  assert.equal(parseJsonOut("no json"), null);
});

test("base58 and the receipt key's public half, as node/src/keys.ts writes it", async () => {
  assert.equal(base58(new Uint8Array([0, 0, 1])), "112");
  assert.equal(base58(new Uint8Array(32)), "11111111111111111111111111111111");
  const { ed25519 } = await import("@noble/curves/ed25519");
  const seed = new Uint8Array(32).fill(7);
  const pub = ed25519.getPublicKey(seed);
  const home = mkdtempSync(join(tmpdir(), "cusp-id-"));
  writeFileSync(join(home, "receipt-key.json"), JSON.stringify([...seed, ...pub]));
  writeFileSync(join(home, "config.json"), JSON.stringify({ api: "https://gw", provider: "P", receiptKeyPath: join(home, "receipt-key.json"), models: [{ id: "qwen/qwen3-8b" }] }));
  assert.equal(keypairPublicKey(join(home, "receipt-key.json")), base58(pub));
  assert.deepEqual(readIdentity(home), { api: "https://gw", provider: "P", signer: base58(pub), models: ["qwen/qwen3-8b"], configured: true });
  assert.equal(readIdentity(join(home, "none")).configured, false);
});
