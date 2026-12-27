import assert from "node:assert/strict";
import { test } from "node:test";

import type { Fetch, FoundEngine } from "../src/engines";
import type { Hardware } from "../src/hardware";
import { detectLocalModels } from "../src/local-models";
import { CATALOG } from "../src/models";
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
    // Only the engines' own lists: no real home directory, no network.
    local: (hw: Hardware, e: FoundEngine[]) => detectLocalModels({ fetch: async () => { throw new Error("offline"); }, engines: e, hardware: hw, home: "/nonexistent-cusp-test-home", env: {} }),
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
  // Already on this machine with the catalogue's quantization: mapped to that exact build.
  assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:8080", "--engine", "llama.cpp", "--map", `Qwen3-8B-Q4_K_M.gguf=qwen/qwen3-8b@${QWEN8_ROOT}`]);
  assert.deepEqual(r.model, { id: "qwen/qwen3-8b", fromMachine: true });
});

const QWEN8_ROOT = CATALOG.find((m) => m.id === "qwen/qwen3-8b")!.ollama!.manifestRoot;

test("a model already in Ollama under a library tag is offered first and served without a download, mapped to the same-quant build", async () => {
  const log: string[][] = [];
  const d = deps(log, {
    engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: ["qwen3:8b", "llama3:8b"] }],
    local: async (hw, e) => detectLocalModels({ hardware: hw, engines: e, home: "/nonexistent-cusp-test-home", env: {}, fetch: async (url) => (url.endsWith("/api/tags") ? new Response(JSON.stringify({ models: [{ name: "qwen3:8b", size: 5_200_000_000, details: { quantization_level: "Q4_K_M" } }, { name: "llama3:8b", details: { quantization_level: "Q4_K_M" } }] })) : Promise.reject(new Error(url))) }),
    ollama: { installed: async () => true, install: async () => assert.fail("no install"), start: async () => assert.fail("already running"), pull: async () => assert.fail("no download") },
  });
  const r = await quickstart(base({ provider: SIGNER }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.ok(d.ui.lines.some((l) => /ready\s+qwen3:8b/.test(l)));
  assert.ok(d.ui.lines.some((l) => /publish\s+llama3:8b: not a catalogue model\. Serve it under your own name/.test(l)));
  assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:11434", "--engine", "ollama", "--provider", SIGNER, "--map", `qwen3:8b=qwen/qwen3-8b@${QWEN8_ROOT}`]);
  assert.deepEqual([r.engine?.model, r.model?.fromMachine, r.local?.length], ["qwen3:8b", true, 2]);
});

test("with nobody to ask, a build the catalogue does not list is shown as publishable, and quickstart downloads the pinned build", async () => {
  const log: string[][] = [];
  const pulls: string[] = [];
  const d = deps(log, {
    engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: ["qwen3:8b-q8_0"] }],
    ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => true, pull: async (n) => void pulls.push(n) },
  });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.ok(d.ui.lines.some((l) => /publish\s+qwen3:8b-q8_0: Qwen3 8B Q8_0: .*not one of them/.test(l)));
  assert.deepEqual(pulls, [QWEN8]);
  assert.deepEqual(r.model, { id: "qwen/qwen3-8b", fromMachine: false, downloadGiB: 4.7 });
});

test("--dry-run changes nothing: no install, pull, init, register, service or start; it lists what a real run would do", async () => {
  const log: string[][] = [];
  const d = deps(log, {
    cli: fakeCli(log, { hasRegister: true }),
    ollama: { installed: async () => false, install: async () => assert.fail("dry run installed"), start: async () => assert.fail("dry run started"), pull: async () => assert.fail("dry run pulled") },
    service: { kind: async () => "launchd", install: async () => assert.fail("dry run installed a service") },
    foreground: async () => assert.fail("dry run started the node"),
  });
  const r = await quickstart(base({ dryRun: true, provider: SIGNER }), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual(log.filter((a) => a[0] !== "help"), [], "the node CLI is never run");
  assert.deepEqual(r.planned, ["install Ollama", "start Ollama", `ollama pull ${QWEN8}`, `cusp-node init --engine-url http://127.0.0.1:11434 --engine ollama --provider ${SIGNER}`, "cusp-node service install (installs the login service and starts the node)"]);
  assert.deepEqual(r.model, { id: "qwen/qwen3-8b", fromMachine: false, downloadGiB: 4.7 });
  assert.ok(d.ui.lines.some((l) => l.includes(`would pull ${QWEN8} (about 4.7 GB)`)));
  assert.ok(!d.ui.lines.some((l) => /pulling|is ready/.test(l)), "a dry run never says it pulled");
  assert.ok(d.ui.lines.some((l) => l.includes("staking runs only with --register")));
  const withRegister = await quickstart(base({ dryRun: true, register: true }), deps([], { ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => assert.fail(), pull: async () => assert.fail() } }));
  assert.ok(withRegister.planned?.includes("cusp-node register"));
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
  const tiny: Hardware = { ...mac, os: "linux", accelerator: "cpu", gpus: [], ramMiB: 2048, modelMemoryMiB: 1228, gpuClass: "cpu-2gb" };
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
  const agent = parseQuickstartArgs(["--yes", "--dry-run", "--json", "--provider", SIGNER, "--no-register"], {}) as QuickstartOptions;
  assert.deepEqual([agent.dryRun, agent.json, agent.provider, agent.register], [true, true, SIGNER, false]);
  assert.equal((parseQuickstartArgs([], { CUSP_PROVIDER: SIGNER }) as QuickstartOptions).provider, SIGNER);
  assert.throws(() => parseQuickstartArgs(["--provider", "abandon abandon abandon"], {}), /wallet address .* never a key or seed/);
  assert.throws(() => parseQuickstartArgs(["--provider", "[12,34,56]"], {}), /wallet address/);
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

test("--model-path <gguf>: inspected from its header, imported into Ollama (no download) and mapped to the same-quant build", async () => {
  const { gguf } = await import("./gguf-fixture");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "cusp-qs-path-"));
  try {
    const file = join(dir, "downloaded-somewhere.gguf");
    writeFileSync(file, gguf({ "general.basename": "Qwen3", "general.size_label": "8B", "general.file_type": 15 }));
    const log: string[][] = [];
    const created: [string, string][] = [];
    const d = deps(log, {
      engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: [] }],
      ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => assert.fail(), pull: async () => assert.fail("no download"), create: async (n, p) => (created.push([n, p]), true) },
    });
    const r = await quickstart(base({ modelPath: file }), d);
    assert.equal(r.code, 0, d.ui.lines.join("\n"));
    assert.deepEqual(created, [["cusp-qwen3-8b-q4_k_m", file]]);
    assert.deepEqual(log[0], ["init", "--engine-url", "http://127.0.0.1:11434", "--engine", "ollama", "--map", `cusp-qwen3-8b-q4_k_m=qwen/qwen3-8b@${QWEN8_ROOT}`]);
    const bad = deps([]);
    assert.equal((await quickstart(base({ modelPath: join(dir, "missing.gguf") }), bad)).code, 2);
    assert.ok(bad.ui.lines.some((l) => l.includes("does not exist")));
    writeFileSync(join(dir, "q8.gguf"), gguf({ "general.basename": "Qwen3", "general.size_label": "8B", "general.file_type": 7 }));
    // A build the catalogue does not list goes to the publish flow, never in as the catalogue model.
    const q8log: string[][] = [];
    const imported: string[] = [];
    const q8 = deps(q8log, {
      fetch: async () => new Response("{}", { status: 404 }),
      engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: [] }],
      ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => assert.fail(), pull: async () => assert.fail(), create: async (n) => (imported.push(n), true) },
      publish: { measure: async () => { throw new Error("out of memory"); } },
    });
    assert.equal((await quickstart(base({ modelPath: join(dir, "q8.gguf") }), q8)).code, 1);
    assert.ok(q8.ui.lines.some((l) => /not a catalogue build: it will be served under your own name/.test(l)));
    assert.ok(q8.ui.lines.some((l) => /does not run on this machine: out of memory/.test(l)));
    assert.deepEqual([imported, q8log], [["cusp-q8:latest"], []]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("interactive: 'Use a model file or folder I point to' takes a path or a server URL", async () => {
  const log: string[][] = [];
  // Choice 2 of [download, point to], then a URL: the engine there is identified and used.
  const ui = scriptedUi(["2", "http://127.0.0.1:18000/v1"]);
  const d = deps(log, { ui, identify: async (u) => ({ engine: "vllm", url: u, version: "0.11.0", models: ["Qwen/Qwen3-8B"] }) });
  const r = await quickstart(base({ yes: false }), d);
  assert.equal(r.code, 0, ui.lines.join("\n"));
  assert.deepEqual(log[0]!.slice(0, 5), ["init", "--engine-url", "http://127.0.0.1:18000", "--engine", "vllm"]);
  assert.throws(() => parseQuickstartArgs(["--model-path", "a.gguf", "--engine-url", "http://x"], {}), /two different sources/);
  assert.equal((parseQuickstartArgs([], { CUSP_MODEL_PATH: "~/m.gguf" }) as QuickstartOptions).modelPath, "~/m.gguf");
  assert.equal((parseQuickstartArgs([], { CUSP_ENGINE_URL: "http://h:8000" }) as QuickstartOptions).engine, "http://h:8000");
});

test("the model picker ranks builds that fit first, then tight ones, and defaults to the recommended model", async () => {
  const log: string[][] = [];
  let pulled: string[] = [];
  const asked: { q: string; labels: string[]; def: number }[] = [];
  const ui = scriptedUi();
  ui.choose = async (q, options, def) => (asked.push({ q, labels: options.map((o) => o.label), def }), options[def]!.value);
  const d = deps(log, {
    ui,
    engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: pulled }],
    ollama: { installed: async () => true, install: async () => true, start: async () => true, pull: async (name) => void (pulled = [name]) },
  });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  const pick = asked.find((a) => a.q.startsWith("Model to serve"))!;
  assert.ok(pick, "the operator is asked which model to serve");
  const ids = pick.labels.map((l) => l.split(/\s{2}/)[1]);
  // 24 GB Mac: Qwen3 4B and 8B fit fully; gpt-oss 20B's weights fit but not its full context, so it comes after
  // every model that fits fully, marked tight.
  for (const id of ["qwen/qwen3-8b", "qwen/qwen3-4b", "openai/gpt-oss-20b"]) assert.ok(ids.includes(id), `${id} is offered`);
  const firstTight = pick.labels.findIndex((l) => l.includes("(tight:"));
  assert.ok(firstTight > 0 && pick.labels.slice(firstTight).every((l) => l.includes("(tight:")), "every tight build after every full fit");
  assert.match(pick.labels[ids.indexOf("openai/gpt-oss-20b")]!, /tight: needs 16 GB/);
  assert.equal(ids[pick.def], "qwen/qwen3-8b", "the default is the largest launch model that fits");
  assert.ok(d.ui.lines.some((l) => l.includes("cusp-node models catalog")), "points to the full catalogue for what does not fit");
});

test("a dry run of --model resolves the exact pinned pull for every catalogue model Ollama can load", async () => {
  const { ollamaBuild } = await import("../src/models");
  const big: Hardware = { ...mac, ramMiB: 2_000_000, modelMemoryMiB: 1_500_000, gpus: [{ vendor: "apple", name: "Apple M5", memoryMiB: 1_500_000 }] };
  for (const m of CATALOG.filter((x) => ollamaBuild(x))) {
    const d = deps([], { detect: async () => big, ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => true, pull: async () => {} } });
    const r = await quickstart(base({ dryRun: true, model: m.id }), d);
    assert.equal(r.code, 0, `${m.id}: ${d.ui.lines.join("\n")}`);
    assert.ok(r.planned?.includes(`ollama pull ${m.ollama!.pull}`), `${m.id}: plans ${m.ollama!.pull}`);
    assert.equal(r.model?.id, m.id);
  }
});

test("on a phone: a computer model is refused, Termux's own Ollama package is planned, and the safety settings are said", async () => {
  const { installPlan } = await import("../src/ollama");
  const phone: Hardware = { os: "linux", arch: "arm64", wsl: false, cpuModel: "SM8650", cpuCores: 8, ramMiB: 11_550, gpus: [], accelerator: "cpu", modelMemoryMiB: 5_197, gpuClass: "phone-sm8650-12gb", phone: { platform: "android", soc: "SM8650", ramTierGB: 12, termux: true } };
  const d = deps([], { detect: async () => phone, ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => true, pull: async () => assert.fail("nothing is pulled") } });
  const r = await quickstart(base({ dryRun: true, model: "qwen/qwen3-8b" }), d);
  assert.ok(d.ui.lines.some((l) => l.includes("made for computers, not phones")), d.ui.lines.join("\n"));
  assert.ok(d.ui.lines.some((l) => l.includes("only while charging, on Wi-Fi")));
  assert.ok(d.ui.lines.some((l) => l.includes("pkg install termux-api")));
  assert.ok(!r.planned?.some((p) => p.startsWith("ollama pull")), "no pull of a desktop model");

  const plan = await installPlan(phone, async () => null);
  assert.deepEqual(plan?.commands, [{ cmd: "pkg", args: ["install", "-y", "ollama"] }]);
  assert.equal(plan?.startsService, false);
  assert.equal(await installPlan({ ...phone, phone: { ...phone.phone!, termux: false } }, async () => null), null, "Android outside Termux: no installer to offer");
});

test("Ollama cloud models are never offered; a legacy model already here is marked legacy, beside the catalogue's better pick, which can be chosen", async () => {
  const log: string[][] = [];
  const pulls: string[] = [];
  const offered: string[][] = [];
  const tags = { models: [{ name: "qwen3:8b", size: 5_200_000_000, details: { quantization_level: "Q4_K_M" } }, { name: "glm-5.2:cloud", size: 380, remote_model: "glm-5.2", remote_host: "https://ollama.com:443" }, { name: "gpt-oss:120b-cloud", size: 384 }] };
  const d = deps(log, {
    engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: ["qwen3:8b"] }],
    local: async (hw, e) => detectLocalModels({ hardware: hw, engines: e, home: "/nonexistent-cusp-test-home", env: {}, fetch: async (url) => (url.endsWith("/api/tags") ? new Response(JSON.stringify(tags)) : Promise.reject(new Error(url))) }),
    ollama: { installed: async () => true, install: async () => assert.fail("no install"), start: async () => true, pull: async (n) => void pulls.push(n) },
  });
  // Answer the first question (models already here) with its second option: the better pick.
  const ui = scriptedUi(["2"]);
  const choose = ui.choose;
  ui.choose = async (q, options, def) => (offered.push(options.map((o) => o.label)), choose(q, options, def));
  d.ui = ui as typeof d.ui;
  const r = await quickstart(base(), d);
  assert.equal(r.code, 0, ui.lines.join("\n"));
  assert.ok(!ui.lines.concat(...offered).some((l) => /cloud/.test(l)), "no cloud model is listed or offered");
  assert.ok(ui.lines.some((l) => /ready\s+qwen3:8b.*\(legacy: a newer catalogue model serves this machine better\)/.test(l)), ui.lines.join("\n"));
  const first = offered[0]!;
  assert.match(first[0]!, /^Qwen3 8B .*\(qwen3:8b\).*no download \(legacy\)$/);
  assert.match(first[1]!, /^Better for this machine: Qwen3\.5 9B \(5\.3 GB download\), the catalogue's best general - AA index 32 vs Qwen3 8B \(legacy\)/);
  assert.ok(first.includes("No, download a catalogue build instead"), "the download choice stays");
  assert.deepEqual(pulls, [CATALOG.find((m) => m.id === "qwen/qwen3.5-9b")!.ollama!.pull]);
  assert.equal(r.model?.id, "qwen/qwen3.5-9b");
});

test("with nobody to ask (--yes), the model already here is still served with no download, and the better pick is said aloud", async () => {
  const log: string[][] = [];
  const d = deps(log, {
    engines: async () => [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: ["qwen3:8b"] }],
    local: async (hw, e) => detectLocalModels({ hardware: hw, engines: e, home: "/nonexistent-cusp-test-home", env: {}, fetch: async (url) => (url.endsWith("/api/tags") ? new Response(JSON.stringify({ models: [{ name: "qwen3:8b", size: 5_200_000_000, details: { quantization_level: "Q4_K_M" } }] })) : Promise.reject(new Error(url))) }),
    ollama: { installed: async () => true, install: async () => assert.fail(), start: async () => true, pull: async () => assert.fail("no download") },
  });
  const r = await quickstart(base(), d);
  assert.equal(r.code, 0, d.ui.lines.join("\n"));
  assert.deepEqual([r.model?.id, r.model?.fromMachine], ["qwen/qwen3-8b", true]);
  assert.ok(d.ui.lines.some((l) => /^ {4}Better for this machine: Qwen3\.5 9B \(5\.3 GB download\).*AA index 32 vs Qwen3 8B \(legacy\).*Serve it instead: cusp-node quickstart --model qwen\/qwen3\.5-9b$/.test(l)), d.ui.lines.join("\n"));
});
