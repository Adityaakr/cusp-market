/** Publishing any local model: against the stub engine and a tiny made-up GGUF. No real model is loaded. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import type { NodeConfig } from "../../src/config";
import type { Fetch, FoundEngine } from "../src/engines";
import type { Hardware } from "../src/hardware";
import { classify, detectLocalModels, shellWord } from "../src/local-models";
import { modelsMain, type ModelsDeps } from "../src/models-cmd";
import { contextFacts } from "../src/model-path";
import type { NodeCli } from "../src/nodecli";
import { findLocal, pickContext, prepare, PublishError, smaller, type PublishDeps } from "../src/publish";
import { quickstart, type QuickstartDeps } from "../src/quickstart";
import { scriptedUi } from "../src/ui";
import { gguf } from "./gguf-fixture";

const HERE = dirname(fileURLToPath(import.meta.url));
const mac: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M4", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M4", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m4-24gb" };
const GiB = 1024 ** 3;
const KV = { "general.architecture": "llama", "general.name": "Tiny Storyteller", "general.size_label": "27B", "general.file_type": 15, "general.base_model.0.repo_url": "https://huggingface.co/ada/base-27b", "llama.context_length": 32768, "llama.block_count": 2, "llama.embedding_length": 64, "llama.attention.head_count": 4 };

let stub: ChildProcess;
let url: string;
let dir: string;
let file: string;
const path = process.env.PATH;

before(async () => {
  const port = await new Promise<number>((r) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });
  url = `http://127.0.0.1:${port}`;
  stub = spawn(process.execPath, [join(HERE, "stub-engine.mjs"), "--port", String(port)], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => stub.stdout!.once("data", r));
  process.env.PATH = `${join(HERE, "bin")}${delimiter}${path}`;
  dir = mkdtempSync(join(tmpdir(), "cusp-publish-test-"));
  file = join(dir, "Tiny Storyteller 27B-Q4_K_M.gguf");
  writeFileSync(file, gguf(KV, { tokens: 20 }));
});
after(() => {
  process.env.PATH = path;
  stub.kill();
});

const engines = async (): Promise<FoundEngine[]> => [{ engine: "ollama", url, version: "0.40.25", models: [] }];
/** The gateway's name check; everything else goes to the stub engine. */
const net = (taken: string[] = []): Fetch & { asked: string[] } => {
  const f = (async (u: string, init?: RequestInit) => {
    const m = /\/v1\/community\/(.+)\/available\?provider=(.*)$/.exec(u);
    if (!m) return fetch(u, init);
    f.asked.push(m[1]!);
    return Response.json({ reason: taken.includes(m[1]!) ? "another provider uses this name" : null });
  }) as Fetch & { asked: string[] };
  f.asked = [];
  return f;
};
const sha = () => createHash("sha256").update(readFileSync(file)).digest("hex");
const pdeps = (o: Partial<PublishDeps> = {}): PublishDeps & { ui: ReturnType<typeof scriptedUi> } =>
  ({ ui: scriptedUi(), fetch: net(), hw: mac, api: "https://gateway.test", provider: "Prov1", nodeEngine: null, handle: null, engines, local: (e: FoundEngine[]) => detectLocalModels({ fetch: fetch as Fetch, engines: e, home: dir, env: {}, hardware: mac }), ...o }) as PublishDeps & { ui: ReturnType<typeof scriptedUi> };

test("a GGUF file the catalogue does not know: hashed, imported, loaded, timed and described from its own metadata", async () => {
  const d = pdeps();
  const p = await prepare({ target: file, as: "ada" }, d);
  assert.deepEqual([p.entry.id, p.entry.engineModel, p.entry.fingerprint, p.entry.quantization, p.entry.contextLength], ["ada/tiny-storyteller-27b-q4_k_m", "cusp-tiny-storyteller-27b-q4_k_m:latest", sha(), "Q4_K_M", 16384]);
  assert.deepEqual(p.engine, { kind: "ollama", url });
  const c = p.entry.community;
  assert.deepEqual([c.name, c.base, c.architecture, c.format, c.file], ["Tiny Storyteller", "ada/base-27b", "llama", "gguf", "Tiny Storyteller 27B-Q4_K_M.gguf"]);
  assert.ok(c.measured!.tps > 0 && c.measured!.memMiB === 64);
  assert.ok(d.ui.lines.some((l) => l.includes(`fingerprint (sha256) ${sha()}`)));
  // Now that Ollama has it, it can also be published by its name there.
  const byName = await prepare({ target: "cusp-tiny-storyteller", as: "ada/again" }, pdeps());
  assert.deepEqual([byName.entry.fingerprint, byName.entry.engineModel], [sha(), "cusp-again:latest"]);
});

test("a taken or reserved name is refused before anything is hashed or loaded; asked again when a person is there", async () => {
  const never = { hash: async () => assert.fail("hashed"), measure: async () => assert.fail("loaded"), create: async () => assert.fail("imported") } as Partial<PublishDeps>;
  await assert.rejects(prepare({ target: file, as: "ada/taken" }, pdeps({ ...never, fetch: net(["ada/taken"]) })), (e: Error) => e instanceof PublishError && /another provider uses this name/.test(e.message));
  await assert.rejects(prepare({ target: file, as: "qwen/mine" }, pdeps(never)), PublishError);
  const ui = scriptedUi(["Ada L", "taken", "Ada L", "My Model"]);
  const p = await prepare({ target: file }, pdeps({ ui, fetch: net(["ada-l/taken"]) }));
  assert.equal(p.entry.id, "ada-l/my-model");
  assert.ok(ui.lines.some((l) => /ada-l\/taken: another provider uses this name/.test(l)));
  // With nobody to ask, the handle comes from the wallet, never from this computer's user name.
  assert.match((await prepare({ target: file }, pdeps())).entry.id, /^node-prov1\//);
});

test("a model that does not run is refused with the engine's reason and a smaller quantization, and its import is removed", async () => {
  await assert.rejects(prepare({ target: file, as: "ada/broken" }, pdeps({ measure: async () => { throw new Error("model requires more system memory"); } })), /does not run on this machine: model requires more system memory\. Try a smaller/);
  const tags = (await (await fetch(`${url}/api/tags`)).json()) as { models: { name: string }[] };
  assert.ok(!tags.models.some((m) => m.name.includes("broken")));
  await assert.rejects(prepare({ target: file, as: "ada/tiny" }, pdeps({ hw: { ...mac, ramMiB: 0, modelMemoryMiB: 0 } })), /cannot run here: the weights are/);
  await assert.rejects(prepare({ target: file, as: "ada/tiny" }, pdeps({ freeBytes: async () => 0 })), /this disk has 0\.0 GB free/);
  await assert.rejects(prepare({ target: "nothing-like-it", as: "ada/x" }, pdeps()), /neither a file nor a model/);
  await assert.rejects(prepare({ target: file, as: "ada/x" }, pdeps({ nodeEngine: { kind: "vllm", url: "http://127.0.0.1:8000" } })), /a node uses one engine/);
});

test("sizes: the context that fits, and the smaller quantization to try", () => {
  assert.equal(pickContext(262_144, 100_000, 2 * GiB), 16_384);
  assert.equal(pickContext(262_144, 200_000, GiB), 4096);
  assert.equal(pickContext(262_144, 200_000, 0), 2048);
  assert.equal(pickContext(1024, null, null), 1024);
  assert.deepEqual(contextFacts(KV), { contextLength: 32768, kvBytesPerToken: 2 * 4 * 32 * 2 });
  assert.match(smaller("Q8_0", 26 * GiB, mac), /Q3_K_M would be about 11\.9 GB/);
  assert.match(smaller("Q8_0", 200 * GiB, mac), /smaller model/);
  assert.match(smaller(null, null, mac), /smaller quantization/);
});

test("detection: any chat model can be published; embeddings cannot; catalogue builds stay as they are", () => {
  const raw = (name: string, quantization: string | null = "Q4_K_M") => classify({ source: "ollama", name, path: null, url, quantization, bytes: 4 * GiB, repo: null }, mac);
  assert.deepEqual([raw("mistral-nemo:12b").publishable, raw("nomic-embed-text:latest").publishable, raw("bge-m3:latest").publishable], [true, false, false]);
  assert.match(raw("nomic-embed-text:latest").note, /not a chat model/);
  assert.deepEqual([raw("qwen3:8b").servable, raw("qwen3:8b").publishable], [true, false]);
  const local = [raw("mistral-nemo:12b"), raw("mistral-small:24b")];
  assert.equal(findLocal("nemo", local).name, "mistral-nemo:12b");
  assert.throws(() => findLocal("mistral", local), /matches 2 models/);
  assert.equal(shellWord("/a b/it's.gguf"), `'/a b/it'\\''s.gguf'`);
});

function node(home: string): { cli: NodeCli; ran: string[][]; entries: unknown[] } {
  const ran: string[][] = [];
  const entries: unknown[] = [];
  return {
    ran,
    entries,
    cli: {
      argv: ["cusp-node"],
      env: {},
      attached: async (a) => {
        ran.push(a);
        const i = a.indexOf("--community");
        if (i > 0) entries.push(JSON.parse(readFileSync(a[i + 1]!, "utf8")));
        return 0;
      },
      captured: async () => ({ code: 0, stdout: "", stderr: "" }),
    },
  };
}

test("models publish and unpublish: added beside the node's models, priced on chain with its wallet, and removed again", async () => {
  const home = mkdtempSync(join(tmpdir(), "cusp-publish-home-"));
  const cfg = { v: 1, api: "https://gateway.test", provider: "Prov1", authorityKeyPath: join(home, "authority.json"), receiptKeyPath: join(home, "receipt-key.json"), engine: { kind: "ollama", url, version: null }, gpuClass: null, capacity: 3, models: [{ id: "qwen/qwen3-8b", manifestRoot: "r8", engineModel: "q", source: "catalogue" }], statusPort: 0, rpc: null, createdAt: "" } as unknown as NodeConfig;
  const { cli, ran, entries } = node(home);
  const lines: string[] = [];
  const deps: ModelsDeps = { home, cli, detect: async () => mac, out: (s) => lines.push(s), ui: scriptedUi(), fetch: net(), engines };
  assert.equal(await modelsMain(["publish", file, "--as", "ada/tiny", "--dry-run"], deps), 0);
  assert.match(lines.join("\n"), /serve it\s+under your own name/);
  assert.deepEqual([ran, entries], [[], []]);
  // No node yet: init creates it with this model.
  assert.equal(await modelsMain(["publish", file, "--as", "ada/tiny"], deps), 0);
  assert.deepEqual(ran[0]!.slice(0, 5), ["init", "--engine-url", url, "--engine", "ollama"]);
  assert.equal((entries[0] as { id: string }).id, "ada/tiny");
  // A node that is set up: the config gains the model and the offer is posted.
  writeFileSync(join(home, "config.json"), JSON.stringify(cfg));
  ran.length = 0;
  assert.equal(await modelsMain(["publish", file, "--as", "ada/tiny", "--price-in", "0.05", "--price-out", "0.20"], deps), 0);
  const saved = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  assert.deepEqual([saved().capacity, saved().models.map((m) => m.id)], [1, ["qwen/qwen3-8b", "ada/tiny"]]);
  assert.deepEqual(ran, [["offer", "--model", "ada/tiny", "--price-in", "0.05", "--price-out", "0.20"]]);
  assert.equal(await modelsMain(["unpublish", "ada/other"], deps), 1);
  assert.equal(await modelsMain(["unpublish", "ada/tiny"], deps), 0);
  assert.deepEqual([ran.at(-1), saved().models.map((m) => m.id)], [["offer", "--model", "ada/tiny", "--close"], ["qwen/qwen3-8b"]]);
  for (const bad of [["publish"], ["publish", file, "--price-in", "1"], ["publish", file, "--price-in", "x", "--price-out", "1"], ["publish", file, "--nope"]]) assert.equal(await modelsMain(bad, deps), 1);
});

test("quickstart --model-path with a model outside the catalogue publishes it; --dry-run only says so", async () => {
  const home = mkdtempSync(join(tmpdir(), "cusp-publish-qs-"));
  mkdirSync(join(home, "logs"), { recursive: true });
  const { cli, ran, entries } = node(home);
  const deps = (): QuickstartDeps => ({ ui: scriptedUi(), fetch: net(), cli, home, identity: () => ({ api: "https://gateway.test", provider: "Prov1", signer: null, models: [], configured: false }), detect: async () => mac, engines, local: async () => [], service: { kind: async () => "none", install: async () => ({ ok: true, detail: "" }) } }) as unknown as QuickstartDeps;
  const opts = { yes: true, ollama: true, service: false, waitSecs: 0, modelPath: file, as: "ada/quick" };
  const dry = await quickstart({ ...opts, dryRun: true }, deps());
  assert.deepEqual([dry.code, dry.planned!.at(-1), ran.length], [0, `cusp-node models publish '${file}' --as ada/quick`, 0]);
  const r = await quickstart(opts, deps());
  assert.deepEqual(r.model, { id: "ada/quick", fromMachine: true, community: true });
  assert.equal((entries[0] as { fingerprint: string }).fingerprint, sha());
  assert.equal(ran[0]![0], "init");
  // Quickstart's own import keeps the context length and the engine it talks to.
  const made: unknown[][] = [];
  const d = deps();
  d.ollama = { installed: async () => true, install: async () => true, start: async () => true, pull: async () => {}, create: async (...a) => (made.push(a), false) };
  assert.notEqual((await quickstart(opts, d)).code, 0);
  assert.deepEqual(made, [["cusp-quick:latest", file, 16384, url]]);
});

test("a model that runs in Ollama's cloud is refused: it is not on this machine", async () => {
  await assert.rejects(prepare({ target: "glm-5.2:cloud", as: "ada/glm" }, pdeps()), (e: Error) => e instanceof PublishError && /runs in Ollama's cloud, not on this machine/.test(e.message));
});
