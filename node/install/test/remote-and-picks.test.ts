import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogRows, renderCatalog } from "../src/catalog-cmd";
import { probeEngine, type Fetch } from "../src/engines";
import type { Hardware } from "../src/hardware";
import { CATALOG, catalogPicks, machineOf, machineTier } from "../src/models";
import { uncensoredWarning } from "../src/publish";
import { betterChoices, betterLabel } from "../src/quickstart";
import { isRemoteModel } from "../src/remote";

const mac: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M5", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M5", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m5-24gb" };
const byId = (id: string) => CATALOG.find((m) => m.id === id)!;

test("Ollama models that run in its cloud are recognised by name or by the remote fields /api/tags gives them", () => {
  for (const n of ["glm-5.2:cloud", "gpt-oss:120b-cloud", "deepseek-v3.1:671b-cloud", "kimi-k2:1t-CLOUD"]) assert.ok(isRemoteModel(n), n);
  assert.ok(isRemoteModel("mystery:latest", { remote_host: "https://ollama.com:443" }));
  for (const n of ["qwen3:8b", "cloudy-model:latest", "hf.co/unsloth/Qwen3.5-9B-GGUF:Q4_K_M", "llama3.2"]) assert.ok(!isRemoteModel(n), n);
});

test("an engine's model list leaves out cloud models", async () => {
  const f: Fetch = async (url) => new Response(JSON.stringify(url.endsWith("/api/version") ? { version: "0.40.26" } : { models: [{ name: "qwen3:8b" }, { name: "glm-5.2:cloud" }, { name: "x:latest", remote_model: "x" }] }));
  assert.deepEqual((await probeEngine(f, "ollama", "http://127.0.0.1:11434"))?.models, ["qwen3:8b"]);
});

test("the catalogue's picks for a 24 GB Mac (16 GB for a model): Qwen3.5 9B, the best general model, never a legacy one", () => {
  assert.equal(machineTier(mac), "16gb");
  const picks = catalogPicks(mac);
  assert.equal(picks[0]?.model.id, "qwen/qwen3.5-9b");
  assert.deepEqual(picks[0]?.roles, ["Best general"]);
  assert.ok(picks.every((p) => !p.model.legacy));
  assert.ok(byId("qwen/qwen3-8b").legacy && byId("qwen/qwen3-4b").legacy);
  // A pick the independent re-check took away (Ornith 9B, best coding at 16 GB in the research) is not offered.
  assert.ok(!picks.some((p) => p.model.id === "ornith-ai/ornith-1.5-9b"));
  assert.equal(catalogPicks({ ...machineOf("cpu", 8), phone: { ramTierGB: 8 } }).length, 0, "a phone gets recommend(), not picks");
  // Offered beside a legacy model already here; not beside the pick itself, and not when nothing is here.
  assert.equal(betterChoices(mac, [byId("qwen/qwen3-8b")])[0]?.model.id, "qwen/qwen3.5-9b");
  assert.deepEqual(betterChoices(mac, [byId("qwen/qwen3.5-9b")]), []);
  assert.deepEqual(betterChoices(mac, []), []);
  assert.equal(betterLabel(betterChoices(mac, [byId("qwen/qwen3-8b")])[0]!, byId("qwen/qwen3-8b")), "Better for this machine: Qwen3.5 9B (5.3 GB download), the catalogue's best general - AA index 32 vs Qwen3 8B (legacy)  best for general, reasoning");
});

test("models catalog names this machine's pick and the legacy models, and suggests the pick", () => {
  const rows = catalogRows(mac);
  assert.deepEqual(rows.find((r) => r.id === "qwen/qwen3.5-9b")?.pick, ["Best general"]);
  assert.ok(rows.find((r) => r.id === "qwen/qwen3.5-9b")!.notes.includes("catalogue pick for this machine: best general"));
  assert.ok(rows.find((r) => r.id === "qwen/qwen3-8b")!.notes.includes("legacy: still fine, but newer models serve the same machines better (listed because buyers ask for it by name)"));
  assert.match(renderCatalog(rows, "this Mac"), /Serve one: cusp-node quickstart --model qwen\/qwen3\.5-9b \(the catalogue's best general pick for this machine\)/);
});

test("publishing a model named uncensored or abliterated warns but does not refuse", () => {
  assert.match(uncensoredWarning("Qwen3-8B-abliterated.Q4_K_M.gguf") ?? "", /"abliterated".*under your own name.*Publishing anyway/);
  assert.match(uncensoredWarning("dolphin uncensored 7b") ?? "", /"uncensored"/);
  assert.equal(uncensoredWarning("qwen3:8b"), null);
});
