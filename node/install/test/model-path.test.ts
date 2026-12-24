import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { Hardware } from "../src/hardware";
import { gguf } from "./gguf-fixture";
import { expandPath, ggufMeta, inspectModelPath } from "../src/model-path";
import { modelsMain, reinitArgs } from "../src/models-cmd";
import { CATALOG } from "../src/models";
import type { NodeCli } from "../src/nodecli";
import type { NodeConfig } from "../../src/config";

const mac16: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M4", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M4", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m4-24gb" };
const QWEN8_ROOT = CATALOG.find((m) => m.id === "qwen/qwen3-8b")!.ollama!.manifestRoot;

const QWEN3_8B_Q4 = { "general.architecture": "qwen3", "general.name": "Qwen3 8B", "general.basename": "Qwen3", "general.size_label": "8B", "general.file_type": 15 };

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "cusp-path-"));
}

test("GGUF header metadata is read without the tokenizer arrays, and a non-GGUF buffer is refused", () => {
  const m = ggufMeta(gguf(QWEN3_8B_Q4, { tokens: 5 }))!;
  assert.equal(m["general.architecture"], "qwen3");
  assert.equal(m["general.file_type"], 15);
  // Cut mid-array: the general.* keys before it are still there.
  const cut = gguf(QWEN3_8B_Q4, { tokens: 1000 }).subarray(0, 400);
  assert.equal(ggufMeta(cut)!["general.size_label"], "8B");
  assert.equal(ggufMeta(Buffer.from("PK\x03\x04 not a model at all, just a zip header....")), null);
});

test("~ and quoted, escaped or relative paths are expanded", () => {
  assert.equal(expandPath("~/models/x.gguf", "/cwd", "/home/u"), "/home/u/models/x.gguf");
  assert.equal(expandPath("'/a b/x.gguf'", "/cwd", "/home/u"), "/a b/x.gguf");
  assert.equal(expandPath("/a\\ b/x.gguf", "/cwd", "/home/u"), "/a b/x.gguf");
  assert.equal(expandPath("x.gguf", "/cwd", "/home/u"), "/cwd/x.gguf");
});

test("a Qwen3 8B Q4_K_M GGUF is matched from its own metadata, whatever the file is called, and is servable", async () => {
  const d = tmp();
  try {
    const p = join(d, "my-model.gguf");
    writeFileSync(p, gguf(QWEN3_8B_Q4, { tokens: 50 }));
    const pm = await inspectModelPath(p, mac16);
    assert.deepEqual([pm.format, pm.model?.id, pm.quantization, pm.servable, pm.meta.architecture, pm.meta.sizeLabel], ["gguf", "qwen/qwen3-8b", "Q4_K_M", true, "qwen3", "8B"]);
    assert.match(pm.note, /imports it into Ollama \(no download; admission checks it\)/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("wrong quantization, unknown family, split parts, single weights files and junk get plain reasons", async () => {
  const d = tmp();
  try {
    writeFileSync(join(d, "q8.gguf"), gguf({ ...QWEN3_8B_Q4, "general.file_type": 7 }));
    const q8 = await inspectModelPath(join(d, "q8.gguf"), mac16);
    assert.deepEqual([q8.model?.id, q8.quantization, q8.servable], ["qwen/qwen3-8b", "Q8_0", false]);
    assert.match(q8.note, /Q8_0: the catalogue lists Qwen3 8B as Q4_K_M GGUF .*not one of them\. Serve it under your own name/);

    writeFileSync(join(d, "llama.gguf"), gguf({ "general.architecture": "llama", "general.basename": "Llama-3.1", "general.size_label": "8B", "general.file_type": 15 }));
    const llama = await inspectModelPath(join(d, "llama.gguf"), mac16);
    assert.deepEqual([llama.model, llama.servable, llama.publishable], [null, false, true]);
    assert.match(llama.note, /not a catalogue model\. Serve it under your own name: cusp-node models publish /);

    writeFileSync(join(d, "Qwen3-8B-Q4_K_M-00002-of-00003.gguf"), gguf(QWEN3_8B_Q4));
    await assert.rejects(inspectModelPath(join(d, "Qwen3-8B-Q4_K_M-00002-of-00003.gguf")), /part 2 of a split GGUF; point at the first part/);
    writeFileSync(join(d, "model.safetensors"), "x");
    await assert.rejects(inspectModelPath(join(d, "model.safetensors")), /one weights file; point at its model folder/);
    writeFileSync(join(d, "notes.txt"), "hello, not a model");
    await assert.rejects(inspectModelPath(join(d, "notes.txt")), /not a GGUF file/);
    await assert.rejects(inspectModelPath(join(d, "missing.gguf")), /does not exist/);
    const locked = join(d, "locked.gguf");
    writeFileSync(locked, gguf(QWEN3_8B_Q4));
    chmodSync(locked, 0o000);
    if (process.getuid?.() !== 0) await assert.rejects(inspectModelPath(locked), /not readable/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("folders: one GGUF inside is used, several are listed, MLX and Hugging Face folders are read from config.json", async () => {
  const d = tmp();
  try {
    mkdirSync(join(d, "one"));
    writeFileSync(join(d, "one", "Qwen3-4B-BF16.gguf"), gguf({ "general.basename": "Qwen3", "general.size_label": "4B", "general.file_type": 32 }));
    writeFileSync(join(d, "one", "mmproj-F16.gguf"), gguf({}));
    const one = await inspectModelPath(join(d, "one"), mac16);
    assert.deepEqual([one.model?.id, one.quantization, one.servable], ["qwen/qwen3-4b", "BF16", true]);

    mkdirSync(join(d, "many"));
    writeFileSync(join(d, "many", "a-Q4_K_M.gguf"), gguf({}));
    writeFileSync(join(d, "many", "a-Q8_0.gguf"), gguf({}));
    await assert.rejects(inspectModelPath(join(d, "many")), /holds 2 GGUF files; point at one of them/);

    const mlx = join(d, "Qwen3-8B-4bit");
    mkdirSync(mlx);
    writeFileSync(join(mlx, "config.json"), JSON.stringify({ model_type: "qwen3", architectures: ["Qwen3ForCausalLM"], quantization: { group_size: 64, bits: 4 } }));
    writeFileSync(join(mlx, "model.safetensors"), Buffer.alloc(64));
    const m = await inspectModelPath(mlx, mac16);
    assert.deepEqual([m.format, m.model?.id, m.quantization, m.servable], ["mlx", "qwen/qwen3-8b", "4bit", false]);
    assert.match(m.note, /\(MLX\).*not one of them/);

    const hf = join(d, "Qwen3-8B");
    mkdirSync(hf);
    writeFileSync(join(hf, "config.json"), JSON.stringify({ architectures: ["Qwen3ForCausalLM"], torch_dtype: "bfloat16", _name_or_path: "Qwen/Qwen3-8B" }));
    writeFileSync(join(hf, "model-00001-of-00002.safetensors"), Buffer.alloc(32));
    const h = await inspectModelPath(hf, mac16);
    assert.deepEqual([h.format, h.model?.id, h.servable], ["hf", "qwen/qwen3-8b", false]);
    assert.match(h.note, /vllm serve .* --served-model-name/);

    mkdirSync(join(d, "empty"));
    await assert.rejects(inspectModelPath(join(d, "empty")), /no config.json and no .gguf file/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

const cfg = (o: Partial<NodeConfig> = {}): NodeConfig =>
  ({ v: 1, api: "https://api.cusp.fi", provider: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", authorityKeyPath: null, receiptKeyPath: "/h/receipt-key.json", engine: { kind: "ollama", url: "http://127.0.0.1:11434" }, gpuClass: null, capacity: 2, models: [{ id: "qwen/qwen3-4b", manifestRoot: "r4", engineModel: "qwen3:4b", source: "operator" }, { id: "qwen/qwen3-8b", manifestRoot: "r8", engineModel: "x", source: "catalogue" }], statusPort: 7470, rpc: null, createdAt: "", ...o }) as unknown as NodeConfig;

test("models add keeps the node's engine, address-linked wallet and earlier --map choices", () => {
  assert.deepEqual(reinitArgs(cfg(), "/h", "n=qwen/qwen3-8b@root"), ["init", "--force", "--engine-url", "http://127.0.0.1:11434", "--engine", "ollama", "--api", "https://api.cusp.fi", "--provider", "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", "--map", "qwen3:4b=qwen/qwen3-4b@r4", "--map", "n=qwen/qwen3-8b@root"]);
  assert.ok(!reinitArgs(cfg({ authorityKeyPath: "/h/authority.json" }), "/h", "m").includes("--provider"));
  assert.deepEqual(reinitArgs(cfg({ authorityKeyPath: "/keys/w.json" }), "/h", "m").slice(8, 10), ["--authority", "/keys/w.json"]);
});

test("models inspect and add: read-only inspect, add imports into Ollama then re-inits, --dry-run runs nothing", async () => {
  const d = tmp();
  const lines: string[] = [];
  const ran: string[][] = [];
  const created: string[] = [];
  const cli: NodeCli = { argv: ["cusp-node"], env: {}, attached: async (a) => (ran.push(a), 0), captured: async () => ({ code: 0, stdout: "", stderr: "" }) };
  try {
    const file = join(d, "qwen.gguf");
    writeFileSync(file, gguf(QWEN3_8B_Q4));
    const deps = { home: d, cli, detect: async () => mac16, create: async (n: string) => (created.push(n), true), out: (s: string) => lines.push(s) };
    assert.equal(await modelsMain(["inspect", file, "--json"], deps), 0);
    assert.equal(JSON.parse(lines.at(-1)!).model.id, "qwen/qwen3-8b");
    assert.equal(await modelsMain(["add", file], deps), 1, "no node yet");
    assert.match(lines.at(-1)!, /cusp-node quickstart --model-path/);
    writeFileSync(join(d, "config.json"), JSON.stringify(cfg()));
    assert.equal(await modelsMain(["add", file, "--dry-run"], deps), 0);
    assert.deepEqual([created, ran], [[], []]);
    assert.equal(await modelsMain(["add", file], deps), 0);
    assert.deepEqual(created, ["cusp-qwen3-8b-q4_k_m"]);
    assert.equal(ran[0]!.at(-1), `cusp-qwen3-8b-q4_k_m=qwen/qwen3-8b@${QWEN8_ROOT}`);
    assert.equal(await modelsMain(["add", "http://127.0.0.1:8000"], deps), 2);
    assert.equal(await modelsMain(["inspect", join(d, "nope.gguf")], deps), 1);
    assert.match(lines.at(-1)!, /does not exist/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
