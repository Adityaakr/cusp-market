import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { catalogMain, catalogRows, infoMain, parseCatalogArgs, renderCatalog, machineLine, type Insight } from "../src/catalog-cmd";
import { clip, recommended, sizeCell } from "../src/catalog-view";
import type { Hardware } from "../src/hardware";
import { CATALOG, machineOf, phoneOf } from "../src/models";

const SNAP = join(import.meta.dirname, "snapshots");
const run = async (argv: string[], columns = 100, color = false, insights: Insight[] | null = null, hw: Hardware | null = null) => {
  const out: string[] = [];
  // models-cmd takes --json out before it calls these, as here.
  const code = await catalogMain(argv.filter((x) => x !== "--json"), hw, (s) => out.push(s), argv.includes("--json"), insights ? async () => insights : null, { columns, color });
  return { code, text: out.join("\n") };
};
const info = async (argv: string[], hw: Hardware | null = null) => {
  const out: string[] = [];
  const code = await infoMain(argv.filter((x) => x !== "--json"), hw, (s) => out.push(s), argv.includes("--json"), null, { columns: 100, color: false });
  return { code, text: out.join("\n") };
};
const MAC24 = ["--accelerator", "apple", "--memory", "24", "--offline"];
const m5: Hardware = { os: "macos", arch: "arm64", wsl: false, cpuModel: "Apple M5", cpuCores: 10, ramMiB: 24576, gpus: [{ vendor: "apple", name: "Apple M5", memoryMiB: 16220 }], accelerator: "apple", modelMemoryMiB: 16220, gpuClass: "apple-m5-24gb" };

/** Compare with the stored snapshot; UPDATE_SNAPSHOTS=1 rewrites it. */
function snapshot(name: string, text: string) {
  const file = join(SNAP, name);
  if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) writeFileSync(file, `${text}\n`);
  assert.equal(text, readFileSync(file, "utf8").replace(/\n$/, ""), `${name} changed: check it, then UPDATE_SNAPSHOTS=1 npm test`);
}

for (const columns of [80, 120]) {
  test(`the default view for a 24 GB Mac at ${columns} columns: every line fits, no line wraps`, async () => {
    const { code, text } = await run(MAC24, columns);
    assert.equal(code, 0);
    for (const l of text.split("\n")) assert.ok([...l].length <= columns, `${[...l].length} > ${columns}: ${l}`);
    snapshot(`catalog-mac-24gb-${columns}.txt`, text);
  });
}

test("the default view: header, what to serve per role with its command, one table of what fits, a footer", async () => {
  const { text } = await run(MAC24, 120);
  const lines = text.split("\n");
  assert.equal(lines[0], "Mac · 24 GB unified memory (15 GB for a model)");
  assert.match(lines[1]!, /^82 models in the catalogue: \d+ fit this machine, \d+ more fit tight$/);
  assert.match(text, /│ General {6}Qwen3\.5 9B .* 5\.3 GB +~11 tok\/s +cusp-node quickstart --model qwen\/qwen3\.5-9b +│/);
  for (const role of ["Fast", "Vision", "Translation"]) assert.match(text, new RegExp(`│ ${role} `));
  assert.match(text, / ★ Qwen3\.5 9B +9\.7B +5\.3 GB +~11 +general reason/);
  assert.match(text, / ~ gpt-oss 20B +21B·3\.6B act/, "tight rows are marked ~ and come after the ones that fit");
  // Nothing the default view leaves out is listed: no URLs, engine lists, benchmark lists, notes or impossible models.
  assert.doesNotMatch(text, /https?:|GPQA|llama\.cpp|vllm|SWE-bench|licence/i);
  assert.doesNotMatch(text, /Bonsai 8B|Kimi K2\.6/, "phone models and models too big are not in the default list");
  assert.match(text, /^\+ \d+ more need a bigger machine, \d+ need an engine this machine lacks - add --all$/m);
  assert.match(text, /^\+ 4 phone models - add --tier phone$/m);
  assert.match(text, /^Details: cusp-node models info <model>/m);
  assert.doesNotMatch(text, /USDC\/day/, "no earnings column without real paid demand");
  assert.doesNotMatch(text, /\x1b\[/, "plain text when not a terminal");
});

test("this machine, described: its chip names it in the header and its speeds apply", async () => {
  const { text } = await run(["--accelerator", "apple", "--memory", "24", "--offline"], 100, false, null, m5);
  assert.equal(text.split("\n")[0], "Apple M5 · 24 GB (15 GB for a model)");
});

test("colour in a terminal: green for the recommended, yellow for tight, dim for legacy", async () => {
  const { text } = await run(MAC24, 120, true);
  assert.match(text, /\x1b\[32m ★ Qwen3\.5 9B/);
  assert.match(text, /\x1b\[33m ~ gpt-oss 20B/);
  assert.match(text, /\x1b\[2m {3}Qwen3 8B /);
});

test("an earnings column appears only when some model had real paid demand", async () => {
  const ins: Insight = { model: "qwen/qwen3.5-9b", measured: [], paid_requests_7d: 40, paid_completion_tokens_7d: 7_000_000, live_nodes: 1, price_out_micro: { lowest: "100000", median: "200000" } };
  const { text } = await run(["--accelerator", "apple", "--memory", "24"], 120, false, [ins]);
  assert.match(text, /USDC\/day/);
  assert.match(text, / ★ Qwen3\.5 9B .* ~0\.10 /);
  const none = await run(["--accelerator", "apple", "--memory", "24"], 120, false, [{ ...ins, paid_completion_tokens_7d: 0 }]);
  assert.doesNotMatch(none.text, /USDC\/day/);
});

test("--all adds what does not fit; --tier phone and a phone show phone models; a phone never sees computer models", async () => {
  const all = await run([...MAC24, "--all"]);
  assert.match(all.text, /Kimi K2\.6/);
  assert.doesNotMatch(all.text, /add --all/);
  const phoneTier = await run([...MAC24, "--tier", "phone"]);
  assert.match(phoneTier.text, /Bonsai 8B \(1-bit\)/);
  const phone = await run(["--accelerator", "phone", "--memory", "8", "--offline"]);
  assert.match(phone.text, /Recommended for this phone/);
  assert.doesNotMatch(phone.text, /Qwen3 8B|gpt-oss|Devstral/);
});

test("a filter narrows the table and drops the recommendations; --json and --wide are the full data and table as before", async () => {
  const g = await run([...MAC24, "--search", "gemma"]);
  assert.doesNotMatch(g.text, /Recommended/);
  assert.match(g.text, /Gemma 4 12B/);
  assert.doesNotMatch(g.text, /Qwen/);
  const h = machineOf("apple", 24);
  const json = await run([...MAC24, "--json"]);
  assert.equal(json.text, JSON.stringify(catalogRows(h, parseCatalogArgs(MAC24))), "JSON: every model, all grades, unchanged");
  const wide = await run([...MAC24, "--wide"]);
  assert.equal(wide.text, renderCatalog(catalogRows(h, parseCatalogArgs(MAC24)), machineLine(h, null, true)));
  assert.deepEqual([parseCatalogArgs(["--all"]).all, parseCatalogArgs(["--wide"]).wide], [true, true]);
});

test("recommendations come from the research's picks for the machine's tier, never a legacy model", () => {
  const rows = catalogRows(machineOf("apple", 24));
  const r = recommended(machineOf("apple", 24), rows, CATALOG);
  assert.deepEqual(r.map((x) => `${x.role}:${x.row.id}`).slice(0, 1), ["General:qwen/qwen3.5-9b"]);
  assert.ok(r.every((x) => !x.row.legacy && x.row.fit === "yes"));
  const phone = recommended(phoneOf(8), catalogRows(phoneOf(8)), CATALOG);
  assert.equal(phone.find((x) => x.role === "General")?.row.id, "qwen/qwen3.5-4b", "the research's 8 GB phone pick");
});

test("cells: sizes of a mixture of experts, cut names", () => {
  assert.equal(sizeCell({ paramsB: 15, activeParamsB: 2.5 }), "15B·2.5B act");
  assert.equal(sizeCell({ paramsB: 1027, activeParamsB: 32 }), "1T·32B act");
  assert.equal(sizeCell({ paramsB: 9.7 }), "9.7B");
  assert.equal(clip("Ternary Bonsai 2.5 27B (2-bit)", 12), "Ternary Bon…");
});

test("models info: one model in full, found by id, short name, name or Ollama name", async () => {
  const card = await info(["qwen3.5-9b", ...MAC24], m5);
  assert.equal(card.code, 0);
  for (const re of [/^Qwen3\.5 9B {2}qwen\/qwen3\.5-9b$/m, /^Maker {9}Qwen \(Alibaba\)$/m, /^This Mac {6}fits: the GGUF build \(int4\) needs 7\.8 GB/m, /^Speed {9}~\d+ tok\/s, estimated/m, /GPQA Diamond 80\.6 \(independent\)/, /LiveCodeBench 65\.6 \(the maker's figure\)/, /^Engines {7}Ollama, llama\.cpp: hf\.co\//m, /^Licence {7}apache-2\.0$/m, /^Serve {9}cusp-node quickstart --model qwen\/qwen3\.5-9b$/m]) assert.match(card.text, re);
  assert.equal((await info(["Qwen3.5 9B", ...MAC24])).code, 0);
  assert.equal((await info(["qwen/qwen3.5-9b", "--json", ...MAC24])).text.startsWith('{"id":"qwen/qwen3.5-9b"'), true);
  const legacy = await info(["qwen/qwen3-8b", ...MAC24]);
  assert.match(legacy.text, /^Notes {9}Legacy: still fine/m);
  const many = await info(["bonsai 8b", ...MAC24]);
  assert.equal(many.code, 2);
  assert.match(many.text, /2 models match "bonsai 8b": prism-ml\/bonsai-8b, prism-ml\/ternary-bonsai-8b/);
  assert.equal((await info(["no-such-model", ...MAC24])).code, 1);
});
