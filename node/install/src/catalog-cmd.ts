/**
 * `cusp-node models catalog`: every model the catalogue pins, grouped by size class, each graded for this machine (or
 * one described with --accelerator and --memory). Read-only: it detects the hardware and prints; nothing is started.
 */
import {
  CATALOG,
  catalogFor,
  contextLabel,
  ENGINES,
  enginesOf,
  machineOf,
  minNeedGiB,
  paramsLabel,
  smallestDownloadGiB,
  TIER_LABEL,
  TIERS,
  type CatalogFilter,
  type CatalogModel,
  type Engine,
  type Fit,
  type MachineShape,
  type ModelFit,
  type Tier,
} from "./models";
import type { Accelerator, Hardware } from "./hardware";

export const CATALOG_HELP = `cusp-node models catalog: every model providers can serve, graded for this machine

  --fits [yes|tight|no]    only models that fit (no value: yes and tight; a comma list works too)
  --tier <t>               small, desktop, workstation or datacentre
  --engine <e>             ollama, llama.cpp, vllm, sglang or mlx
  --search <text>          match the id, name, licence or best-for badge
  --accelerator <a> --memory <GB>
                           grade another machine: apple (unified memory), nvidia or amd (VRAM summed over GPUs),
                           cpu (RAM)
  --json                   one JSON array

fits: yes = the pinned build and its full context fit; tight = the weights fit, so it serves with a shorter context
and leaves the machine little room; no = the weights do not fit. Serve one with cusp-node quickstart --model <id>.
`;

export interface CatalogArgs extends CatalogFilter {
  accelerator?: Accelerator;
  memoryGB?: number;
}

export class CatalogArgError extends Error {}

const FITS: Fit[] = ["yes", "tight", "no"];
const ACCELERATORS: Accelerator[] = ["apple", "nvidia", "amd", "cpu"];

export function parseCatalogArgs(argv: string[]): CatalogArgs {
  const o: CatalogArgs = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = argv[i + 1];
    const val = () => {
      if (next === undefined || next.startsWith("--")) throw new CatalogArgError(`${a} needs a value`);
      i++;
      return next;
    };
    if (a === "--fits") {
      if (next === undefined || next.startsWith("--")) o.fits = ["yes", "tight"];
      else {
        i++;
        const list = next.split(",").map((s) => s.trim().toLowerCase());
        for (const f of list) if (!FITS.includes(f as Fit)) throw new CatalogArgError(`--fits takes yes, tight or no; got ${f}`);
        o.fits = list as Fit[];
      }
    } else if (a === "--tier") {
      const t = val().toLowerCase().replace("data-centre", "datacentre").replace("datacenter", "datacentre");
      if (!TIERS.includes(t as Tier)) throw new CatalogArgError(`--tier takes ${TIERS.join(", ")}; got ${t}`);
      o.tier = t as Tier;
    } else if (a === "--engine") {
      const e = val().toLowerCase().replace(/^llamacpp$|^llama-cpp$/, "llama.cpp");
      if (!ENGINES.includes(e as Engine)) throw new CatalogArgError(`--engine takes ${ENGINES.join(", ")}; got ${e}`);
      o.engine = e as Engine;
    } else if (a === "--search") o.search = val();
    else if (a === "--accelerator" || a === "--gpu") {
      const x = val().toLowerCase();
      if (!ACCELERATORS.includes(x as Accelerator)) throw new CatalogArgError(`--accelerator takes ${ACCELERATORS.join(", ")}; got ${x}`);
      o.accelerator = x as Accelerator;
    } else if (a === "--memory") {
      o.memoryGB = Number(val().replace(/gb$/i, ""));
      if (!(o.memoryGB > 0)) throw new CatalogArgError("--memory is the machine's memory in GB, for example 24");
    } else if (a.startsWith("--")) throw new CatalogArgError(`unknown option ${a} (see cusp-node models catalog --help)`);
    else o.search = [o.search, a].filter(Boolean).join(" ");
  }
  if (o.memoryGB !== undefined && !o.accelerator) throw new CatalogArgError("--memory needs --accelerator apple, nvidia, amd or cpu");
  if (o.accelerator && o.memoryGB === undefined) throw new CatalogArgError("--accelerator needs --memory <GB>");
  return o;
}

const gb = (x: number) => (x >= 100 ? `${Math.round(x)} GB` : `${Number(x.toFixed(1))} GB`);
const yn = (b: boolean) => (b ? "yes" : "no");

/** The second line under a model: hardware, engine requirements, badges and published scores, when there are any. */
function notes(x: ModelFit): string[] {
  const m = x.model;
  const out: string[] = [];
  if (m.bestFor?.length) out.push(`best for ${m.bestFor.join(", ")}`);
  if (m.benchmarks?.length) out.push(m.benchmarks.map((b) => `${b.name} ${b.score}`).join(", "));
  if (m.hardware) out.push(`needs ${m.hardware}`);
  const needs = [m.ollama?.needs && `GGUF: ${m.ollama.needs}`, m.vllm?.needs && `vLLM: ${m.vllm.needs}`, m.mlx?.needs && `MLX: ${m.mlx.needs}`].filter(Boolean);
  out.push(...(needs as string[]));
  if (!x.builds.length) out.push(`no build this machine can run: it is pinned for ${enginesOf(m).join(", ")} (vLLM and SGLang need a Linux GPU, MLX a Mac)`);
  return out;
}

export interface CatalogRow {
  id: string;
  label: string;
  tier: Tier;
  params: string;
  paramsB: number;
  activeParamsB: number | null;
  fit: Fit;
  /** The build the grade is for (null when this machine can run none), and what it needs to fit fully. */
  build: string | null;
  needGiB: number;
  downloadGiB: number;
  engines: Engine[];
  tools: boolean;
  reasoning: boolean;
  contextLength: number;
  licence: string;
  launch: boolean;
  bestFor: string[];
  benchmarks: CatalogModel["benchmarks"];
  hardware: string | null;
  notes: string[];
}

export function catalogRows(h: MachineShape, f: CatalogFilter = {}, catalog: CatalogModel[] = CATALOG): CatalogRow[] {
  return catalogFor(h, f, catalog).map((x) => {
    const m = x.model;
    return {
      id: m.id,
      label: m.label,
      tier: m.tier,
      params: paramsLabel(m),
      paramsB: m.paramsB,
      activeParamsB: m.activeParamsB ?? null,
      fit: x.fit,
      build: x.best ? `${x.best.build} ${x.best.quantization}` : null,
      needGiB: x.best?.needGiB ?? minNeedGiB(m),
      downloadGiB: x.best?.weightsGiB ?? smallestDownloadGiB(m),
      engines: enginesOf(m),
      tools: m.tools,
      reasoning: m.reasoning,
      contextLength: m.contextLength,
      licence: m.licence,
      launch: m.launch,
      bestFor: m.bestFor ?? [],
      benchmarks: m.benchmarks ?? [],
      hardware: m.hardware ?? null,
      notes: notes(x),
    };
  });
}

const COLS = ["MODEL", "PARAMS", "FITS", "NEEDS", "DOWNLOAD", "ENGINES", "TOOLS", "REASONING", "CONTEXT"] as const;

/** The table, grouped by tier, as plain text. */
export function renderCatalog(rows: CatalogRow[], machine: string): string {
  const cells = (r: CatalogRow) => [r.id, r.params, r.fit, gb(r.needGiB), gb(r.downloadGiB), r.engines.join(" "), yn(r.tools), yn(r.reasoning), contextLabel(r.contextLength)];
  const width = COLS.map((c, i) => Math.max(c.length, ...rows.map((r) => cells(r)[i]!.length)));
  const line = (xs: string[]) => `  ${xs.map((x, i) => (i === xs.length - 1 ? x : x.padEnd(width[i]!))).join("  ")}`.trimEnd();
  const out = [`${CATALOG.length} models in the catalogue, each a pinned build. ${machine}`, ""];
  if (!rows.length) out.push("  no model matches these filters");
  for (const t of TIERS) {
    const mine = rows.filter((r) => r.tier === t);
    if (!mine.length) continue;
    out.push(TIER_LABEL[t], line([...COLS]));
    for (const r of mine) {
      out.push(line(cells(r)));
      if (r.notes.length) out.push(`      ${r.notes.join("; ")}`);
    }
    out.push("");
  }
  out.push("yes: fits with its full context. tight: the weights fit, so it serves with a shorter context. no: too big here.");
  out.push("Serve one: cusp-node quickstart --model <id>. Any other model on this machine: cusp-node models publish.");
  return out.join("\n");
}

export function machineLine(h: MachineShape, hw: Hardware | null, described: boolean): string {
  const g = Math.floor(h.modelMemoryMiB / 1024);
  if (described) return `Graded for ${h.accelerator === "apple" ? "a Mac" : h.accelerator === "cpu" ? "a machine without a GPU" : `${h.accelerator === "nvidia" ? "NVIDIA" : "AMD"} GPUs`} with ${g} GB for a model.`;
  return hw ? `This machine (${hw.gpuClass}) has ${g} GB for a model.` : "This machine's hardware was not detected; every model is graded as too big.";
}

export async function catalogMain(argv: string[], hw: Hardware | null, out: (s: string) => void, json: boolean): Promise<number> {
  if (argv.includes("--help") || argv.includes("help")) {
    out(CATALOG_HELP);
    return 0;
  }
  let a: CatalogArgs;
  try {
    a = parseCatalogArgs(argv);
  } catch (e) {
    if (!(e instanceof CatalogArgError)) throw e;
    out(json ? JSON.stringify({ error: e.message }) : `${e.message}\n\n${CATALOG_HELP}`);
    return 2;
  }
  const described = a.accelerator !== undefined;
  const h: MachineShape = described ? machineOf(a.accelerator!, a.memoryGB!) : (hw ?? { accelerator: "cpu", os: "linux", modelMemoryMiB: 0 });
  const rows = catalogRows(h, a);
  out(json ? JSON.stringify(rows) : renderCatalog(rows, machineLine(h, hw, described)));
  return 0;
}
