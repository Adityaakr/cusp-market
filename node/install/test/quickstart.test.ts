import assert from "node:assert/strict";
import { test } from "node:test";

import type { Fetch, FoundEngine } from "../src/engines";
import type { Hardware } from "../src/hardware";
import type { NodeCli, NodeIdentity } from "../src/nodecli";
import { engineKind, httpBase, parseQuickstartArgs, quickstart, type QuickstartDeps, type QuickstartOptions } from "../src/quickstart";
import { scriptedUi } from "../src/ui";

const mac: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M5", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M5", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m5-24gb" };
const SIGNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const API = "http://127.0.0.1:18787";
const QWEN8 = "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M";

/** A cusp-node stand-in: records commands; `help` lists `register` only when asked to. */
function fakeCli(log: string[][], opts: { hasRegister?: boolean; initCode?: number } = {}): NodeCli {
  return {
    argv: ["/home/u/.cusp/bin/cusp-node"],
    env: {},
    attached: async (args) => {
      log.push(args);
      return args[0] === "init" ? (opts.initCode ?? 0) : 0;
    },
    captured: async (args) => {
      log.push(args);
      return { code: 0, stdout: args[0] === "help" ? `Commands\n  init\n  start\n${opts.hasRegister ? "  register\n" : ""}` : "", stderr: "" };
    },
  };
}

function identityAfterInit(log: string[][], configured = false): (home: string) => NodeIdentity {
  return () => (log.some((a) => a[0] === "init") ? { api: API, provider: "Prov1111111111111111111111111111111111111111", signer: SIGNER, models: ["qwen/qwen3-8b"], configured: true } : { api: null, provider: null, signer: configured ? SIGNER : null, models: [], configured });
}

function gatewayFetch(connectedAfter: number): Fetch & { calls: number } {
  const f = (async (url: string) => {
    f.calls++;
    assert.equal(url, `${API}/v1/node/status?signer=${SIGNER}`);
    const connected = f.calls > connectedAfter;
    return new Response(JSON.stringify({ connected, status: connected ? "unregistered" : null, endpoints: [{ model: "qwen/qwen3-8b", routable: false, reason: "provider not registered on chain" }] }));
  }) as Fetch & { calls: number };
  f.calls = 0;
  return f;
}

const base = (o: Partial<QuickstartOptions> = {}): QuickstartOptions => ({ yes: true, ollama: true, service: true, waitSecs: 5, ...o });

function deps(log: string[][], over: Partial<QuickstartDeps> = {}): QuickstartDeps & { ui: ReturnType<typeof scriptedUi> } {
  return {
    ui: scriptedUi(),
    fetch: gatewayFetch(1),
    cli: fakeCli(log),
    home: "/home/u/.cusp/node",
    identity: identityAfterInit(log),
    detect: async () => mac,
    engines: async () => [],
    service: { kind: async () => "launchd", install: async () => ({ ok: true, detail: "launchd agent loaded" }) },
    ...over,
  } as QuickstartDeps & { ui: ReturnType<typeof scriptedUi> };
}

test("fresh Mac with nothing installed: installs Ollama, pulls the pinned Qwen3 8B GGUF, inits, starts a service, waits for connected", async () => {
  const calls: string[] = [];
  const log: string[][] = [];
  let pulled: string[] = [];
  const d = deps(log, {
    engines: async () => (calls.includes("start") ? [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: pulled }] : []),
    ollama: {
      installed: async () => calls.includes("install"),
      install: async () => (calls.push("install"), true),
      start: async () => (calls.push("start"), true),
      pull: async (name) => {
        calls.push(`pull ${name}`);
        pulled = [name];
      },
    },
  });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(calls, ["install", "start", `pull ${QWEN8}`]);
  assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:11434", "--engine", "ollama"]);
  assert.deepEqual(log[1], ["help"]);
  assert.equal(log.length, 2, "no register command in this build, so nothing more runs");
  assert.ok(d.ui.lines.some((l) => l.includes("no `register` yet")));
  assert.deepEqual([r.connected, r.gatewayStatus, r.service, r.gateway, r.signer], [true, "unregistered", "launchd", API, SIGNER]);
  assert.ok(d.ui.lines.some((l) => l.includes("provider not registered on chain")));
});

test("an existing Ollama with the build already pulled: no install, no pull; a second run passes --force", async () => {
  const log: string[][] = [];
  const d = deps(log, {
    identity: identityAfterInit(log, true),
    engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: [QWEN8, "llama3:8b"] }],
    ollama: { installed: async () => assert.fail("no install"), install: async () => assert.fail(), start: async () => assert.fail(), pull: async () => assert.fail("no pull") },
  });
  const r = await quickstart(base({ gateway: "http://127.0.0.1:18787/" }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:11434", "--engine", "ollama", "--api", API, "--force"]);
});

test("a running llama-server is reused, and --model maps its model to the CUSP id", async () => {
  const log: string[][] = [];
  const llama: FoundEngine = { engine: "llama.cpp", url: "http://127.0.0.1:8080", version: "b6000", models: ["Qwen3-8B-Q4_K_M.gguf"] };
  const d = deps(log, { engines: async () => [llama] });
  const r = await quickstart(base({ model: "qwen/qwen3-8b" }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:8080", "--engine", "llama.cpp", "--map", "Qwen3-8B-Q4_K_M.gguf=qwen/qwen3-8b"]);
});

test("register runs when the build has it and --register is given; --no-service runs start in the foreground", async () => {
  const log: string[][] = [];
  let fg = 0;
  const d = deps(log, {
    cli: fakeCli(log, { hasRegister: true }),
    engines: async () => [{ engine: "vllm", url: "http://127.0.0.1:8000", version: "0.35.0", models: ["Qwen/Qwen3-8B"] }],
    foreground: async () => (fg++, 0),
  });
  const r = await quickstart(base({ register: true, service: false }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.ok(log.some((a) => a[0] === "register"));
  assert.equal(fg, 1);
  assert.equal(r.service, undefined);
});

test("a machine too small for any pinned build stops with advice instead of pulling", async () => {
  const log: string[][] = [];
  const tiny: Hardware = { ...mac, os: "linux", accelerator: "cpu", gpus: [], ramMiB: 4096, modelMemoryMiB: 2457, gpuClass: "cpu-4gb" };
  const d = deps(log, { detect: async () => tiny });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 1);
  assert.ok(d.ui.lines.some((l) => l.includes("--engine <url>")));
  assert.deepEqual(log, []);
});

test("a vLLM-only model on the Ollama path stops with a pointer to Docker", async () => {
  const log: string[][] = [];
  const d = deps(log);
  const r = await quickstart(base({ model: "google/gemma-4-26b-a4b-it" }), d);
  assert.equal(r.code, 1);
  assert.ok(d.ui.lines.some((l) => l.includes("vLLM only")));
});

test("init failure stops before register and start", async () => {
  const log: string[][] = [];
  const d = deps(log, { cli: fakeCli(log, { initCode: 4 }), engines: async () => [{ engine: "llama.cpp", url: "http://127.0.0.1:8080", version: null, models: ["m"] }] });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 4);
  assert.deepEqual(log.map((a) => a[0]), ["init"]);
});

test("gateway never sees the node: exit 3 with a pointer to the log", async () => {
  const log: string[][] = [];
  const d = deps(log, { engines: async () => [{ engine: "llama.cpp", url: "http://127.0.0.1:8080", version: null, models: ["m"] }], fetch: gatewayFetch(1e9) });
  const r = await quickstart(base({ waitSecs: 0 }), d);
  assert.equal(r.code, 3);
  assert.equal(r.connected, false);
  assert.ok(d.ui.lines.some((l) => l.includes("node.log")));
});

test("argument parsing, engine kinds and gateway URL forms", () => {
  assert.deepEqual(parseQuickstartArgs(["--yes", "--model", "qwen3:8b", "--no-service", "--wait", "30"], {}), { yes: true, ollama: true, service: false, waitSecs: 30, gateway: undefined, model: "qwen3:8b" });
  assert.equal((parseQuickstartArgs([], { CUSP_API: "https://gw" }) as QuickstartOptions).gateway, "https://gw");
  assert.equal((parseQuickstartArgs(["--api", "http://x"], {}) as QuickstartOptions).gateway, "http://x");
  assert.deepEqual(parseQuickstartArgs(["--help"], {}), { help: true });
  assert.throws(() => parseQuickstartArgs(["--bogus"], {}), /unknown option/);
  assert.throws(() => parseQuickstartArgs(["--model"], {}), /needs a value/);
  assert.equal(engineKind("openai"), "openai-compatible");
  assert.equal(httpBase("wss://api.example/v1/node/connect?signer=x"), "https://api.example");
  assert.equal(httpBase("ws://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  assert.equal(httpBase("https://api.example"), "https://api.example");
});

test("--engine <url> is identified by its own API and passed to init with its kind", async () => {
  const log: string[][] = [];
  const d = deps(log, { identify: async (u) => ({ engine: "llama.cpp", url: u, version: "b7000", models: ["Qwen3-4B-BF16.gguf"] }) });
  const r = await quickstart(base({ engine: "http://127.0.0.1:18080/v1" }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:18080", "--engine", "llama.cpp"]);
  const none = deps([], { identify: async () => null });
  assert.equal((await quickstart(base({ engine: "http://127.0.0.1:1" }), none)).code, 1);
});

test("an engine that already serves a pinned build is used even when this machine is too small for it", async () => {
  const log: string[][] = [];
  const d = deps(log, {
    detect: async () => ({ ...(await deps([]).detect()), modelMemoryMiB: 4 * 1024 }),
    identify: async (u) => ({ engine: "ollama", url: u, version: "0.40.25", models: ["hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"] }),
  });
  const r = await quickstart(base({ engine: "http://gpu-box:11434" }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(log[0], ["init", "--engine-url", "http://gpu-box:11434", "--engine", "ollama"]);
});
