import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { Fetch } from "../src/engines";
import type { Hardware } from "../src/hardware";
import { detectLocalModels, familyOf, quantOf } from "../src/local-models";

const mac16: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M4", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M4", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m4-24gb" };

/** Nothing answers: every engine API fails, as when no engine runs. */
const offline: Fetch = async () => {
  throw new Error("connection refused");
};

function fixtureHome(): string {
  return mkdtempSync(join(tmpdir(), "cusp-local-"));
}

function put(path: string, body: string | Buffer = "") {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

test("family and quantization come from names, and look-alike models do not match", () => {
  assert.equal(familyOf("qwen3:8b")?.id, "qwen/qwen3-8b");
  assert.equal(familyOf("hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M")?.id, "qwen/qwen3-8b");
  assert.equal(familyOf("Qwen_Qwen3-4B-BF16.gguf")?.id, "qwen/qwen3-4b");
  assert.equal(familyOf("gpt-oss:20b")?.id, "openai/gpt-oss-20b");
  assert.equal(familyOf("mlx-community/gemma-4-26b-a4b-it-4bit")?.id, "google/gemma-4-26b-a4b-it");
  assert.equal(familyOf("qwen3-vl:8b"), null);
  assert.equal(familyOf("qwen2.5:7b"), null);
  assert.equal(familyOf("llama3.1:8b"), null);
  assert.equal(quantOf("Qwen3-8B-Q4_K_M.gguf"), "Q4_K_M");
  assert.equal(quantOf("hf.co/unsloth/Qwen3-4B-GGUF:BF16"), "BF16");
  assert.equal(quantOf("Qwen3-8B-4bit"), "4bit");
  assert.equal(quantOf("qwen3:8b"), null);
});

test("Ollama running: its list is read, quantization comes from its details, and a library tag of the same quant is servable but not the pinned build", async () => {
  const f: Fetch = async (url) => {
    if (url.endsWith("/api/tags"))
      return new Response(
        JSON.stringify({
          models: [
            { name: "qwen3:8b", size: 5_200_000_000, details: { quantization_level: "Q4_K_M" } },
            { name: "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", size: 5_000_000_000, details: { quantization_level: "Q4_K_M" } },
            { name: "qwen3:4b-q8_0", size: 4_400_000_000, details: { quantization_level: "Q8_0" } },
            { name: "llama3.1:8b", size: 4_900_000_000, details: { quantization_level: "Q4_K_M" } },
          ],
        }),
      );
    throw new Error(`unexpected ${url}`);
  };
  const home = fixtureHome();
  try {
    const found = await detectLocalModels({ fetch: f, home, env: {}, hardware: mac16, engines: [{ engine: "ollama", url: "http://127.0.0.1:11434", version: "0.40.25", models: [] }] });
    const by = Object.fromEntries(found.map((m) => [m.name, m]));
    assert.equal(found[0]!.name, "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", "the pinned build sorts first");
    assert.deepEqual([by["hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"]!.servable, by["hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"]!.exact], [true, true]);
    assert.deepEqual([by["qwen3:8b"]!.servable, by["qwen3:8b"]!.exact, by["qwen3:8b"]!.quantization], [true, false, "Q4_K_M"]);
    assert.match(by["qwen3:8b"]!.note, /not its pinned file; admission checks it/);
    // Q8_0 is a real Qwen3 4B, but the catalogue's GGUF build is BF16: never reported as servable or as BF16.
    assert.deepEqual([by["qwen3:4b-q8_0"]!.model?.id, by["qwen3:4b-q8_0"]!.servable, by["qwen3:4b-q8_0"]!.quantization], ["qwen/qwen3-4b", false, "Q8_0"]);
    assert.match(by["qwen3:4b-q8_0"]!.note, /not one of them\. Serve it under your own name: cusp-node models publish qwen3:4b-q8_0$/);
    assert.equal(by["llama3.1:8b"]!.model, null);
    assert.deepEqual([by["llama3.1:8b"]!.publishable, by["qwen3:4b-q8_0"]!.publishable, by["qwen3:8b"]!.publishable], [true, true, false]);
    assert.match(by["llama3.1:8b"]!.note, /^not a catalogue model\. Serve it under your own name: cusp-node models publish llama3\.1:8b$/);
    assert.equal(by["qwen3:8b"]!.fits, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Ollama not running: models are read from its manifests and config blobs on disk, without starting it", async () => {
  const home = fixtureHome();
  try {
    const root = join(home, ".ollama", "models");
    put(join(root, "manifests", "registry.ollama.ai", "library", "qwen3", "8b"), JSON.stringify({ config: { digest: "sha256:abc" }, layers: [{ mediaType: "application/vnd.ollama.image.model", size: 5_225_000_000 }] }));
    put(join(root, "blobs", "sha256-abc"), JSON.stringify({ model_format: "gguf", model_family: "qwen3", file_type: "Q4_K_M" }));
    put(join(root, "manifests", "hf.co", "ggml-org", "gpt-oss-20b-GGUF", "MXFP4"), JSON.stringify({ layers: [{ mediaType: "application/vnd.ollama.image.model", size: 12_100_000_000 }] }));
    const found = await detectLocalModels({ fetch: offline, home, env: {}, hardware: mac16 });
    const by = Object.fromEntries(found.map((m) => [m.name, m]));
    assert.deepEqual([by["qwen3:8b"]!.source, by["qwen3:8b"]!.quantization, by["qwen3:8b"]!.servable, by["qwen3:8b"]!.url], ["ollama", "Q4_K_M", true, null]);
    const oss = by["hf.co/ggml-org/gpt-oss-20b-GGUF:MXFP4"]!;
    assert.deepEqual([oss.model?.id, oss.exact, oss.servable, oss.sizeGiB], ["openai/gpt-oss-20b", true, true, 11.3]);
    // The catalogue's MXFP4 build needs 16 GB; this Mac has 15.8 GB for a model.
    assert.equal(oss.fits, false);
    assert.equal(found[0]!.name, "qwen3:8b", "a servable model that fits sorts before one that does not");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GGUF files in the Hugging Face cache, LM Studio's folders and ~/models, and MLX repos: listed with how to serve them, never as servable by quickstart", async () => {
  const home = fixtureHome();
  try {
    const hub = join(home, ".cache", "huggingface", "hub");
    put(join(hub, "models--Qwen--Qwen3-8B-GGUF", "snapshots", "rev1", "Qwen3-8B-Q4_K_M.gguf"), Buffer.alloc(1024));
    put(join(hub, "models--mlx-community--Qwen3-8B-4bit", "snapshots", "rev2", "model.safetensors"), Buffer.alloc(2048));
    put(join(hub, "models--mlx-community--Qwen3-8B-4bit", "snapshots", "rev2", "config.json"), "{}");
    put(join(home, ".lmstudio", "models", "lmstudio-community", "Qwen3-4B-GGUF", "Qwen3-4B-BF16.gguf"), Buffer.alloc(512));
    put(join(home, ".lmstudio", "models", "lmstudio-community", "Qwen3-4B-GGUF", "mmproj-Qwen3-4B-F16.gguf"), Buffer.alloc(16));
    put(join(home, "models", "mistral-7b-instruct-v0.3.Q4_K_M.gguf"), Buffer.alloc(256));
    const found = await detectLocalModels({ fetch: offline, home, env: {}, hardware: mac16 });
    const by = Object.fromEntries(found.map((m) => [m.name, m]));
    assert.equal(found.some((m) => /mmproj/.test(m.name)), false, "vision projectors are not models");
    const hf = by["Qwen/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf"]!;
    assert.deepEqual([hf.source, hf.model?.id, hf.exact, hf.servable], ["gguf", "qwen/qwen3-8b", true, false]);
    assert.match(hf.note, /llama-server -m .*Qwen3-8B-Q4_K_M\.gguf --jinja --port 8080/);
    const mlx = by["mlx-community/Qwen3-8B-4bit"]!;
    assert.deepEqual([mlx.source, mlx.quantization, mlx.servable], ["mlx", "4bit", false]);
    assert.match(mlx.note, /\(MLX\).*not one of them\. Serve it under your own name/);
    const lms = by["lmstudio-community/Qwen3-4B-GGUF/Qwen3-4B-BF16.gguf"]!;
    assert.deepEqual([lms.source, lms.model?.id, lms.servable], ["lmstudio", "qwen/qwen3-4b", false]);
    assert.match(lms.note, /lms server start/);
    assert.equal(by["mistral-7b-instruct-v0.3.Q4_K_M.gguf"]!.model, null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("running vLLM, LM Studio and llama-server: the full vLLM repo and a same-quant LM Studio build are servable; a quantized vLLM repo is not", async () => {
  const home = fixtureHome();
  const f: Fetch = async (url) => {
    if (url === "http://127.0.0.1:1234/api/v0/models") return new Response(JSON.stringify({ data: [{ id: "qwen3-4b", type: "llm", publisher: "lmstudio-community", quantization: "BF16" }, { id: "text-embedding-nomic", type: "embeddings" }] }));
    throw new Error(`unexpected ${url}`);
  };
  try {
    const found = await detectLocalModels({
      fetch: f,
      home,
      env: {},
      hardware: mac16,
      engines: [
        { engine: "vllm", url: "http://127.0.0.1:8000", version: "0.11.0", models: ["Qwen/Qwen3-8B", "Qwen/Qwen3-8B-AWQ"] },
        { engine: "lmstudio", url: "http://127.0.0.1:1234", version: null, models: ["qwen3-4b", "text-embedding-nomic"] },
        { engine: "llama.cpp", url: "http://127.0.0.1:8080", version: "b6000", models: ["Qwen3-8B-Q8_0.gguf"] },
      ],
    });
    const by = Object.fromEntries(found.map((m) => [`${m.source} ${m.name}`, m]));
    assert.deepEqual([by["vllm Qwen/Qwen3-8B"]!.servable, by["vllm Qwen/Qwen3-8B"]!.quantization], [true, "bf16"]);
    assert.equal(by["vllm Qwen/Qwen3-8B-AWQ"]!.servable, false);
    assert.deepEqual([by["lmstudio qwen3-4b"]!.servable, by["lmstudio qwen3-4b"]!.url], [true, "http://127.0.0.1:1234"]);
    assert.equal(by["lmstudio text-embedding-nomic"], undefined);
    assert.deepEqual([by["llama.cpp Qwen3-8B-Q8_0.gguf"]!.servable, by["llama.cpp Qwen3-8B-Q8_0.gguf"]!.quantization], [false, "Q8_0"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("detection is quick on an empty machine and reads nothing it should not", async () => {
  const home = fixtureHome();
  try {
    const t = Date.now();
    assert.deepEqual(await detectLocalModels({ fetch: offline, home, env: {}, hardware: mac16 }), []);
    assert.ok(Date.now() - t < 1_000);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
