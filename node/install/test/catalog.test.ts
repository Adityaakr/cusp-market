import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogMain, catalogRows, parseCatalogArgs, renderCatalog } from "../src/catalog-cmd";
import { appleModelShare, type Hardware } from "../src/hardware";
import {
  CATALOG,
  catalogFor,
  defaultPrice,
  enginesOf,
  fitOf,
  grade,
  machineOf,
  ollamaBuild,
  paramsLabel,
  TIERS,
  type CatalogModel,
} from "../src/models";
import { CATALOG as GATEWAY } from "../../../api/src/catalog/models";

const mac24 = machineOf("apple", 24);
const h100 = machineOf("nvidia", 80);

const fake = (over: Partial<CatalogModel>): CatalogModel => ({
  id: "test/model",
  label: "Test",
  launch: false,
  tier: "small",
  paramsB: 2,
  contextLength: 32768,
  licence: "apache-2.0",
  tools: true,
  reasoning: false,
  ollama: null,
  vllm: null,
  ...over,
});

test("grade: yes when the build fits with its context, tight when only the weights fit, else no", () => {
  assert.equal(grade(8, 5, 15), "yes");
  assert.equal(grade(16, 11.3, 15), "tight");
  assert.equal(grade(16, 14.5, 15), "no", "a weights file within 1 GB of the limit is too big");
  assert.equal(grade(60, 48, 15), "no");
});

test("machineOf follows detectHardware's memory rules", () => {
  assert.equal(mac24.modelMemoryMiB, appleModelShare(24 * 1024));
  assert.equal(machineOf("apple", 64).modelMemoryMiB, appleModelShare(64 * 1024));
  assert.equal(machineOf("cpu", 16).modelMemoryMiB, Math.floor(16 * 1024 * 0.6));
  assert.equal(h100.modelMemoryMiB, 80 * 1024);
  assert.equal(h100.os, "linux");
});

test("fit per machine: GGUF anywhere, vLLM only on a Linux GPU, MLX only on a Mac", () => {
  const gemma = CATALOG.find((m) => m.id === "google/gemma-4-26b-a4b-it")!;
  assert.deepEqual(fitOf(gemma, mac24).builds, [], "a vLLM-only model has no build a Mac can run");
  assert.equal(fitOf(gemma, mac24).fit, "no");
  assert.equal(fitOf(gemma, h100).fit, "yes");
  assert.equal(fitOf(gemma, h100).best?.build, "vllm");

  const gpt = CATALOG.find((m) => m.id === "openai/gpt-oss-20b")!;
  assert.equal(fitOf(gpt, mac24).fit, "tight", "11.3 GB of weights in about 15.8 GB, 16 GB for the full context");
  assert.equal(fitOf(gpt, machineOf("apple", 36)).fit, "yes");

  const mlx = fake({ mlx: { repo: "a/b-mlx", revision: "0".repeat(40), manifestRoot: "1".repeat(64), quantization: "int4", downloadGiB: 2, needGiB: 3 } });
  assert.equal(fitOf(mlx, mac24).fit, "yes");
  assert.equal(fitOf(mlx, h100).fit, "no");
  assert.deepEqual(enginesOf(mlx), ["mlx"]);
});

test("a GGUF that needs llama.cpp is not an Ollama build, but still lists llama.cpp", () => {
  const onebit = fake({ ollama: { pull: "hf.co/x/y-GGUF:Q1_0", manifestRoot: "2".repeat(64), quantization: "1bit", downloadGiB: 1.2, needGiB: 2, engines: ["llama.cpp"], needs: "llama.cpp b8500 or newer" } });
  assert.equal(ollamaBuild(onebit), null);
  assert.deepEqual(enginesOf(onebit), ["llama.cpp"]);
  assert.equal(fitOf(onebit, mac24).fit, "yes");
  const rows = catalogRows(mac24, {}, [onebit]);
  assert.ok(rows[0]!.notes.some((n) => n.includes("llama.cpp b8500")));
});

test("filters: fits, tier, engine and search", () => {
  assert.deepEqual(catalogFor(mac24, { fits: ["yes"] }).map((x) => x.model.id), ["qwen/qwen3-4b", "qwen/qwen3-8b"]);
  assert.deepEqual(catalogFor(mac24, { tier: "small" }).map((x) => x.model.id), ["qwen/qwen3-4b"]);
  assert.ok(catalogFor(mac24, { engine: "vllm" }).some((x) => x.model.id === "google/gemma-4-26b-a4b-it"));
  assert.deepEqual(catalogFor(mac24, { engine: "mlx" }).filter((x) => !x.model.mlx), []);
  assert.deepEqual(catalogFor(mac24, { search: "GEMMA" }).map((x) => x.model.id), ["google/gemma-4-26b-a4b-it"]);
  // Tier order, then smallest first.
  const tiers = catalogFor(h100).map((x) => TIERS.indexOf(x.model.tier));
  assert.deepEqual(tiers, [...tiers].sort((a, b) => a - b));
});

test("parseCatalogArgs: bare --fits means yes and tight; bad values are refused", () => {
  assert.deepEqual(parseCatalogArgs(["--fits"]).fits, ["yes", "tight"]);
  assert.deepEqual(parseCatalogArgs(["--fits", "--tier", "small"]), { fits: ["yes", "tight"], tier: "small" });
  assert.deepEqual(parseCatalogArgs(["--fits", "no"]).fits, ["no"]);
  assert.equal(parseCatalogArgs(["--engine", "llamacpp"]).engine, "llama.cpp");
  assert.equal(parseCatalogArgs(["--tier", "data-centre"]).tier, "datacentre");
  assert.deepEqual(parseCatalogArgs(["--accelerator", "nvidia", "--memory", "48GB"]), { accelerator: "nvidia", memoryGB: 48 });
  assert.throws(() => parseCatalogArgs(["--fits", "maybe"]), /yes, tight or no/);
  assert.throws(() => parseCatalogArgs(["--memory", "24"]), /needs --accelerator/);
  assert.throws(() => parseCatalogArgs(["--tier", "huge"]), /small, desktop/);
});

test("the table groups by tier and shows MoE active parameters", async () => {
  const text = renderCatalog(catalogRows(mac24), "test machine");
  assert.match(text, /Small: 1-4B/);
  assert.match(text, /21B \(3\.6B active\)/);
  assert.ok(text.indexOf("qwen/qwen3-4b") < text.indexOf("qwen/qwen3-8b"));
  assert.equal(paramsLabel({ paramsB: 975, activeParamsB: 41 }), "975B (41B active)");

  const lines: string[] = [];
  const hw = { gpuClass: "apple-m5-24gb", ...mac24 } as Hardware;
  assert.equal(await catalogMain(["--fits", "yes"], hw, (s) => lines.push(s), true), 0);
  const rows = JSON.parse(lines[0]!) as { id: string; fit: string }[];
  assert.ok(rows.length && rows.every((r) => r.fit === "yes"));
  assert.equal(await catalogMain(["--tier", "nope"], hw, () => {}, false), 2);
});

test("default prices go by tier", () => {
  assert.deepEqual(defaultPrice("qwen/qwen3-8b"), { in: "0.05", out: "0.20" });
  assert.deepEqual(defaultPrice("qwen/qwen3-4b"), { in: "0.02", out: "0.08" });
  assert.deepEqual(defaultPrice("someone/else"), { in: "0.05", out: "0.20" });
});

test("installer and gateway catalogues list the same models with the same facts", () => {
  assert.deepEqual(CATALOG.map((m) => m.id).sort(), GATEWAY.map((m) => m.id).sort(), "every gateway model is offered by the installer and back");
  for (const m of CATALOG) {
    const g = GATEWAY.find((x) => x.id === m.id)!;
    assert.equal(m.contextLength, g.contextLength, `${m.id}: context`);
    assert.equal(m.tools, g.supports.tools, `${m.id}: tools`);
    assert.equal(m.reasoning, g.supports.reasoning, `${m.id}: reasoning`);
    assert.equal(m.licence, g.licence, `${m.id}: licence`);
    assert.equal(m.paramsB, g.paramsB, `${m.id}: parameters`);
    assert.ok(m.ollama || m.vllm || m.mlx, `${m.id}: at least one pinned build`);
    if (m.mlx) {
      const man = g.manifests.find((x) => x.root === m.mlx!.manifestRoot);
      assert.ok(man && !man.file, `${m.id}: MLX build pins a safetensors manifest`);
      assert.deepEqual([m.mlx.repo, m.mlx.revision, m.mlx.quantization], [man.repo, man.commit, man.quantization]);
    }
    for (const b of [m.ollama, m.vllm, m.mlx]) if (b) assert.ok(b.needGiB >= ("downloadGiB" in b ? b.downloadGiB : b.weightsGiB), `${m.id}: need covers the weights`);
    if (m.tier === "datacentre") assert.ok(m.hardware, `${m.id}: a data-centre model says what hardware it takes`);
    for (const x of m.benchmarks ?? []) assert.match(x.source, /^https:\/\//, `${m.id}: ${x.name} cites its source`);
  }
  // Every gateway manifest is reachable from an installer build or is a base the builds name.
  for (const g of GATEWAY) {
    const m = CATALOG.find((x) => x.id === g.id)!;
    const roots = new Set([m.ollama?.manifestRoot, m.vllm?.manifestRoot, m.mlx?.manifestRoot].filter(Boolean));
    for (const man of g.manifests) assert.ok(roots.has(man.root) || g.manifests.some((x) => x.base === man.root), `${g.id}: manifest ${man.root.slice(0, 8)} is an installer build`);
  }
});
