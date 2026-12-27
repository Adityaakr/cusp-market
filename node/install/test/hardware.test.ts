import assert from "node:assert/strict";
import { test } from "node:test";

import { appleChip, appleModelShare, detectHardware, gpuSlug, parseNvidiaSmi, parseRocmSmi, type Probe } from "../src/hardware";
import { CATALOG, findModel, fitting, recommend } from "../src/models";

const GiB = 1024 ** 3;

function probe(over: Partial<Probe> & { cmds?: Record<string, string> }): Probe {
  const cmds = over.cmds ?? {};
  return {
    platform: "linux",
    arch: "x64",
    osRelease: "6.8.0-generic",
    cpuModel: "AMD Ryzen 9 7950X",
    cpuCores: 32,
    ramBytes: 64 * GiB,
    run: async (cmd) => cmds[cmd] ?? null,
    readText: async (p) => (p === "/proc/version" ? (cmds["/proc/version"] ?? "Linux version 6.8.0") : null),
    ...over,
  };
}

test("nvidia-smi rows parse, names keep their commas out of the memory column", () => {
  assert.deepEqual(parseNvidiaSmi("NVIDIA GeForce RTX 3090, 24576\nNVIDIA GeForce RTX 3090, 24576\n"), [
    { vendor: "nvidia", name: "NVIDIA GeForce RTX 3090", memoryMiB: 24576 },
    { vendor: "nvidia", name: "NVIDIA GeForce RTX 3090", memoryMiB: 24576 },
  ]);
  assert.deepEqual(parseNvidiaSmi("garbage\n\n"), []);
});

test("rocm-smi json parses VRAM", () => {
  const out = JSON.stringify({ card0: { "Card Series": "Radeon RX 7900 XTX", "VRAM Total Memory (B)": String(24 * GiB) } });
  assert.deepEqual(parseRocmSmi(out), [{ vendor: "amd", name: "Radeon RX 7900 XTX", memoryMiB: 24576 }]);
  assert.deepEqual(parseRocmSmi("not json"), []);
});

test("gpu class slugs follow the spec's format", () => {
  assert.equal(appleChip("Apple M4 Pro"), "m4-pro");
  assert.equal(appleChip("Apple M5"), "m5");
  assert.equal(appleChip("Intel(R) Core(TM) i9"), null);
  assert.equal(gpuSlug("NVIDIA GeForce RTX 3090"), "rtx-3090");
  assert.equal(gpuSlug("NVIDIA H100 80GB HBM3"), "h100");
  assert.equal(gpuSlug("Tesla T4"), "t4");
  assert.equal(gpuSlug("NVIDIA RTX 6000 Ada Generation"), "rtx-6000-ada-generation");
});

test("Apple silicon: unified memory share and gpuClass", async () => {
  const h = await detectHardware(probe({ platform: "darwin", arch: "arm64", ramBytes: 24 * GiB, cmds: { sysctl: "Apple M5\n" } }));
  assert.equal(h.os, "macos");
  assert.equal(h.accelerator, "apple");
  assert.equal(h.gpuClass, "apple-m5-24gb");
  assert.equal(h.modelMemoryMiB, appleModelShare(24 * 1024));
  assert.ok(h.modelMemoryMiB < 16 * 1024 && h.modelMemoryMiB > 15 * 1024);
});

test("Linux with two 3090s sums VRAM; WSL is detected from /proc/version", async () => {
  const h = await detectHardware(
    probe({ cmds: { "nvidia-smi": "NVIDIA GeForce RTX 3090, 24576\nNVIDIA GeForce RTX 3090, 24576\n", "/proc/version": "Linux version 5.15.153.1-microsoft-standard-WSL2" } }),
  );
  assert.equal(h.wsl, true);
  assert.equal(h.accelerator, "nvidia");
  assert.equal(h.modelMemoryMiB, 49152);
  assert.equal(h.gpuClass, "2x-rtx-3090-24gb");
});

test("CPU-only Linux uses 60% of RAM", async () => {
  const h = await detectHardware(probe({ ramBytes: 16 * GiB }));
  assert.equal(h.accelerator, "cpu");
  assert.equal(h.gpuClass, "cpu-16gb");
  assert.equal(h.modelMemoryMiB, Math.floor(16 * 1024 * 0.6));
});

test("recommendations: largest launch model that fits, vLLM on NVIDIA Linux", async () => {
  const mac24 = await detectHardware(probe({ platform: "darwin", arch: "arm64", ramBytes: 24 * GiB, cmds: { sysctl: "Apple M5" } }));
  assert.deepEqual([recommend(mac24)?.model.id, recommend(mac24)?.engine], ["qwen/qwen3-8b", "ollama"]);

  // 48 GB Mac: about 36 GB usable. Gemma 4 has no Ollama build in the catalogue, so gpt-oss 20B is the largest.
  const mac48 = await detectHardware(probe({ platform: "darwin", arch: "arm64", ramBytes: 48 * GiB, cmds: { sysctl: "Apple M4 Pro" } }));
  assert.equal(recommend(mac48)?.model.id, "openai/gpt-oss-20b");

  // 8 GB Mac: about 5 GB usable, too small for a launch model: the largest all-round model that fits.
  const mac8 = await detectHardware(probe({ platform: "darwin", arch: "arm64", ramBytes: 8 * GiB, cmds: { sysctl: "Apple M2" } }));
  assert.equal(recommend(mac8)?.model.id, "qwen/qwen3.5-4b");
  assert.match(recommend(mac8)!.why, /largest all-round model/);

  const rtx3090 = await detectHardware(probe({ cmds: { "nvidia-smi": "NVIDIA GeForce RTX 3090, 24576" } }));
  assert.deepEqual([recommend(rtx3090)?.model.id, recommend(rtx3090)?.engine], ["qwen/qwen3-8b", "vllm"]);

  const h100 = await detectHardware(probe({ cmds: { "nvidia-smi": "NVIDIA H100 80GB HBM3, 81559" } }));
  assert.deepEqual([recommend(h100)?.model.id, recommend(h100)?.engine], ["google/gemma-4-26b-a4b-it", "vllm"]);

  // 15 GB is too small for a vLLM launch build; Ollama runs Qwen3 8B Q4_K_M.
  const t4 = await detectHardware(probe({ cmds: { "nvidia-smi": "Tesla T4, 15360" } }));
  assert.deepEqual([recommend(t4)?.model.id, recommend(t4)?.engine], ["qwen/qwen3-8b", "ollama"]);

  // 4 GB, CPU only: 2.4 GB for a model, room for the smallest model only.
  const small = await detectHardware(probe({ ramBytes: 4 * GiB }));
  assert.equal(recommend(small)?.model.id, "qwen/qwen3.5-0.8b");
  const tiny = await detectHardware(probe({ ramBytes: 2 * GiB }));
  assert.equal(recommend(tiny), null);
  assert.deepEqual(fitting(tiny), []);
});

test("lookups accept ids, short tags, Ollama pull names and vLLM repos", () => {
  assert.equal(findModel("qwen3:8b")?.id, "qwen/qwen3-8b");
  assert.equal(findModel("QWEN/QWEN3-8B")?.id, "qwen/qwen3-8b");
  assert.equal(findModel("hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M")?.id, "qwen/qwen3-8b");
  assert.equal(findModel("openai/gpt-oss-20b")?.ollama?.pull, "hf.co/ggml-org/gpt-oss-20b-GGUF:MXFP4");
  assert.equal(findModel("nope"), undefined);
});

test("every installer build is a manifest the gateway accepts (api/src/catalog/models.ts)", async () => {
  const { CATALOG: GATEWAY } = await import("../../../api/src/catalog/models");
  for (const m of CATALOG) {
    const g = GATEWAY.find((x: { id: string }) => x.id === m.id);
    assert.ok(g, `${m.id} is in the gateway catalogue`);
    if (m.ollama) {
      const man = g.manifests.find((x: { root: string }) => x.root === m.ollama!.manifestRoot);
      assert.ok(man?.file, `${m.id}: Ollama build pins a GGUF manifest`);
      const [repo, quant] = m.ollama.pull.replace(/^hf\.co\//, "").split(":");
      assert.equal(repo, man.repo, `${m.id}: pull repo`);
      assert.ok(man.file.toUpperCase().includes(quant.toUpperCase()), `${m.id}: ${quant} is in ${man.file}`);
      assert.equal(m.ollama.quantization, man.quantization);
    }
    if (m.vllm) {
      const man = g.manifests.find((x: { root: string }) => x.root === m.vllm!.manifestRoot);
      assert.ok(man && !man.file, `${m.id}: vLLM build pins a safetensors manifest`);
      assert.deepEqual([m.vllm.repo, m.vllm.revision, m.vllm.quantization], [man.repo, man.commit, man.quantization]);
    }
  }
});
