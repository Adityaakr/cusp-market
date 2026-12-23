import assert from "node:assert/strict";
import { test } from "node:test";

import type { Fetch, FoundEngine } from "../src/engines";
import type { Hardware } from "../src/hardware";
import type { NodeCli } from "../src/nodecli";
import { httpBase, parseQuickstartArgs, quickstart, type QuickstartDeps, type QuickstartOptions } from "../src/quickstart";
import { scriptedUi } from "../src/ui";

const mac: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M5", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M5", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m5-24gb" };
const SIGNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

function fakeCli(log: string[][], status: Record<string, unknown> = { signer: SIGNER, provider: "Prov1111111111111111111111111111111111111111", gateway: "ws://127.0.0.1:18787" }): NodeCli {
  return {
    argv: ["/home/u/.cusp/bin/cusp-node"],
    env: {},
    attached: async (args) => {
      log.push(args);
      return 0;
    },
    captured: async (args) => {
      log.push(args);
      return { code: 0, stdout: JSON.stringify(status), stderr: "" };
    },
  };
}

function gatewayFetch(connectedAfter: number): Fetch & { calls: number } {
  const f = (async (url: string) => {
    f.calls++;
    assert.equal(url, `http://127.0.0.1:18787/v1/node/status?signer=${SIGNER}`);
    const connected = f.calls > connectedAfter;
    return new Response(JSON.stringify({ connected, status: connected ? "unregistered" : null, endpoints: [{ model: "qwen/qwen3-8b", routable: false, reason: "provider not registered on chain" }] }));
  }) as Fetch & { calls: number };
  f.calls = 0;
  return f;
}

const base = (o: Partial<QuickstartOptions> = {}): QuickstartOptions => ({ yes: true, ollama: true, service: true, waitSecs: 5, ...o });

function deps(over: Partial<QuickstartDeps> & { engines?: () => Promise<FoundEngine[]> }): QuickstartDeps & { ui: ReturnType<typeof scriptedUi> } {
  const ui = scriptedUi();
  return {
    ui,
    fetch: gatewayFetch(1),
    cli: fakeCli([]),
    detect: async () => mac,
    engines: async () => [],
    service: { kind: async () => "launchd", install: async () => ({ ok: true, detail: "launchd agent loaded" }) },
    ...over,
  } as QuickstartDeps & { ui: ReturnType<typeof scriptedUi> };
}

test("fresh Mac with nothing installed: installs Ollama, pulls Qwen3 8B, inits, starts a service, waits for connected", async () => {
  const calls: string[] = [];
  const log: string[][] = [];
  let pulled: string[] = [];
  const d = deps({
    cli: fakeCli(log),
    engines: async () => (calls.includes("start") ? [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: pulled }] : []),
    ollama: {
      installed: async () => calls.includes("install"),
      install: async () => (calls.push("install"), true),
      start: async () => (calls.push("start"), true),
      pull: async (tag) => {
        calls.push(`pull ${tag}`);
        pulled = [tag];
      },
    },
  });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(calls, ["install", "start", "pull qwen3:8b"]);
  assert.deepEqual(log[0], ["init", "--yes", "--engine", "http://127.0.0.1:11434", "--engine-model", "qwen3:8b", "--model", "qwen/qwen3-8b"]);
  assert.deepEqual(log[1], ["status", "--json", "--offline"]);
  assert.equal(log.length, 2, "register is skipped by default");
  assert.equal(r.connected, true);
  assert.equal(r.gatewayStatus, "unregistered");
  assert.equal(r.service, "launchd");
  assert.ok(d.ui.lines.some((l) => l.includes("provider not registered on chain")));
});

test("a running llama-server is reused; nothing is installed or pulled", async () => {
  const log: string[][] = [];
  const llama: FoundEngine = { engine: "llama.cpp", url: "http://127.0.0.1:8080", version: "b6000", models: ["qwen3-8b"] };
  const d = deps({
    cli: fakeCli(log),
    engines: async () => [llama],
    ollama: { installed: async () => assert.fail("no install"), install: async () => assert.fail(), start: async () => assert.fail(), pull: async () => assert.fail() },
  });
  const r = await quickstart(base({ gateway: "wss://gw.example/v1/node/connect" }), { ...d, fetch: (async (u: string) => new Response(JSON.stringify({ connected: u.startsWith("https://gw.example/v1/node/status"), status: "probation" }))) as Fetch });
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(log[0], ["init", "--yes", "--engine", "http://127.0.0.1:8080", "--engine-model", "qwen3-8b", "--gateway", "wss://gw.example/v1/node/connect"]);
  assert.equal(r.gateway, "wss://gw.example/v1/node/connect");
});

test("--register runs cusp-node register; --no-service runs start in the foreground", async () => {
  const log: string[][] = [];
  let fg = 0;
  const d = deps({
    cli: fakeCli(log),
    engines: async () => [{ engine: "vllm", url: "http://127.0.0.1:8000", version: "0.13.0", models: ["Qwen/Qwen3-8B"] }],
    foreground: async () => (fg++, 0),
  });
  const r = await quickstart(base({ register: true, service: false }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.ok(log.some((a) => a[0] === "register"));
  assert.equal(fg, 1);
  assert.equal(r.service, undefined);
});

test("a machine too small for any model stops with advice instead of pulling", async () => {
  const tiny: Hardware = { ...mac, os: "linux", accelerator: "cpu", gpus: [], ramMiB: 4096, modelMemoryMiB: 2457, gpuClass: "cpu-4gb" };
  const d = deps({ detect: async () => tiny });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 1);
  assert.ok(d.ui.lines.some((l) => l.includes("--engine <url>")));
});

test("init failure stops before register and start", async () => {
  const log: string[][] = [];
  const cli = { ...fakeCli(log), attached: async (a: string[]) => (log.push(a), a[0] === "init" ? 4 : 0) };
  const d = deps({ cli, engines: async () => [{ engine: "llama.cpp", url: "http://127.0.0.1:8080", version: null, models: ["m"] }] });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 4);
  assert.deepEqual(log.map((a) => a[0]), ["init"]);
});

test("gateway never sees the node: exit 3 with a pointer to the log", async () => {
  const d = deps({ engines: async () => [{ engine: "llama.cpp", url: "http://127.0.0.1:8080", version: null, models: ["m"] }], fetch: gatewayFetch(1e9) });
  const r = await quickstart(base({ waitSecs: 0 }), d);
  assert.equal(r.code, 3);
  assert.equal(r.connected, false);
  assert.ok(d.ui.lines.some((l) => l.includes("node.log")));
});

test("argument parsing and gateway URL forms", () => {
  assert.deepEqual(parseQuickstartArgs(["--yes", "--model", "qwen3:8b", "--no-service", "--wait", "30"], {}), { yes: true, ollama: true, service: false, waitSecs: 30, gateway: undefined, model: "qwen3:8b" });
  assert.equal((parseQuickstartArgs([], { CUSP_GATEWAY_URL: "ws://x" }) as QuickstartOptions).gateway, "ws://x");
  assert.deepEqual(parseQuickstartArgs(["--help"], {}), { help: true });
  assert.throws(() => parseQuickstartArgs(["--bogus"], {}), /unknown option/);
  assert.throws(() => parseQuickstartArgs(["--model"], {}), /needs a value/);
  assert.equal(httpBase("wss://api.example/v1/node/connect?signer=x"), "https://api.example");
  assert.equal(httpBase("ws://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  assert.equal(httpBase("https://api.example"), "https://api.example");
});
