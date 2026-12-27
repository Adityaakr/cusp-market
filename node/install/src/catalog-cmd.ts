/**
 * `cusp-node models catalog`: every model the catalogue pins, grouped by size class, each graded for this machine (or
 * one described with --accelerator and --memory). Read-only: it detects the hardware and prints; nothing is started.
 */
import {
  CATALOG,
  catalogFor,
  catalogPicks,
  DEFAULT_PRICE,
  earningsPerDay,
  estimateTps,
  contextLabel,
  ENGINES,
  enginesOf,
  machineOf,
  minNeedGiB,
  paramsLabel,
  phoneOf,
  phoneSpeed,
  smallestDownloadGiB,
  TIER_LABEL,
  TIERS,
  type CatalogFilter,
  type CatalogPick,
  type CatalogModel,
  type Engine,
  type Fit,
  type MachineShape,
  type ModelFit,
  type Tier,
} from "./models";
import type { Accelerator, Hardware } from "./hardware";
import { findForInfo, recommended, renderDefault, renderInfo } from "./catalog-view";

/**
 * Output tokens per second for a model on a machine, and where the number comes from: measured by CUSP nodes on
 * devices like it, else estimated (from a published run on a phone, for a phone, or from memory bandwidth). Null when
 * it does not fit.
 */
export function speedFor(x: ModelFit, h: MachineShape, ins?: Insight): { tps: number; source: "measured" | "estimate"; nodes: number; why: string | null } | null {
  if (x.fit === "no" || x.refused) return null;
  const seen = measuredLike(ins, h.gpuClass);
  if (seen) return { tps: seen.tps, source: "measured", nodes: seen.nodes, why: `speed measured on ${seen.nodes} ${seen.nodes === 1 ? "device" : "devices"} like this one` };
  const ph = h.phone ? phoneSpeed(x.model) : null;
  if (ph) return { tps: Math.round(ph.tps), source: "estimate", nodes: 0, why: `speed estimated from a published run on ${ph.device} with ${ph.runtime}${ph.vendor ? ", the maker's figure" : ""}` };
  const est = estimateTps(x.model, x.best, h);
  return est === null ? null : { tps: est, source: "estimate", nodes: 0, why: null };
}

/** One model's row of the gateway's `GET /v1/provider-insights`. */
export interface Insight {
  model: string;
  measured: { gpu_class: string; nodes: number; tps_p50: number }[];
  paid_requests_7d: number;
  paid_completion_tokens_7d: number;
  live_nodes: number;
  price_out_micro: { lowest: string; median: string } | null;
}

/** Fetch the gateway's insights; null when it is unreachable or does not offer them yet. */
export async function fetchInsights(api: string, f: (url: string, init?: RequestInit) => Promise<Response> = fetch): Promise<Insight[] | null> {
  try {
    const r = await f(`${api.replace(/\/+$/, "")}/v1/provider-insights`, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { data?: Insight[] };
    return Array.isArray(j.data) ? j.data : null;
  } catch {
    return null;
  }
}

/** `apple-m5-24gb` and `apple-m5-32gb` are devices like each other: the same chip, any memory. */
export const deviceFamily = (gpuClass: string): string => gpuClass.replace(/-\d+gb$/, "");

/** Measured speed on devices like this one: the exact class first, else the same chip family. */
export function measuredLike(i: Insight | undefined, gpuClass: string | undefined): { tps: number; nodes: number } | null {
  if (!i || !gpuClass) return null;
  const exact = i.measured.filter((x) => x.gpu_class === gpuClass);
  const pool = exact.length ? exact : i.measured.filter((x) => deviceFamily(x.gpu_class) === deviceFamily(gpuClass));
  if (!pool.length) return null;
  const nodes = pool.reduce((n, x) => n + x.nodes, 0);
  return { tps: Math.round(pool.reduce((t, x) => t + x.tps_p50 * x.nodes, 0) / nodes), nodes };
}

export const CATALOG_HELP = `cusp-node models catalog: the models this machine can serve, best first

By default: what to serve on this machine (one model per role, with the command), then one table of the models that
fit, picks first. Details of one model: cusp-node models info <model>.

  --all                    also the models that do not fit here
  --wide                   every column and note, all models, grouped by size class (the full view)
  --fits [yes|tight|no]    only these grades (no value: yes and tight; a comma list works too)
  --tier <t>               phone, small, desktop, workstation or datacentre (phone models show only on a phone
                           or with --tier phone)
  --engine <e>             ollama, llama.cpp, vllm, sglang or mlx
  --search <text>          match the id, name, licence or best-for badge
  --accelerator <a> --memory <GB>
                           grade another machine: apple (unified memory), nvidia or amd (VRAM summed over GPUs),
                           cpu (RAM), phone (its RAM: 6, 8, 12 or 16)
  --offline                do not ask the gateway for measured speeds and demand
  --json                   one JSON array: every model the filters match, all grades

★ recommended for this machine. ~ tight: the weights fit, so it serves with a shorter context and leaves the machine
little room. ! the model has a note (beta, legacy, a licence condition, an engine or hardware requirement): see
models info. Tok/s: a plain number was measured on CUSP nodes like this one; ~13 is estimated from memory bandwidth
(or, on a phone, a published run). USDC/day: only for a model buyers paid for in the last 7 days:
a day's share of that paid output, split with the nodes serving it now, at the providers' median price; an estimate,
never more than this machine can generate. "no paid demand yet" otherwise. Serve one with cusp-node quickstart
--model <id>.
`;

export interface CatalogArgs extends CatalogFilter {
  accelerator?: Accelerator | "phone";
  memoryGB?: number;
  offline?: boolean;
  /** Also the models that do not fit. */
  all?: boolean;
  /** The full table: every column and note. */
  wide?: boolean;
}

/** Where the text goes: its width in columns, and whether to colour it. */
export interface Term {
  columns: number;
  color: boolean;
}

const PIPED: Term = { columns: 100, color: false };

export class CatalogArgError extends Error {}

const FITS: Fit[] = ["yes", "tight", "no"];
const ACCELERATORS: (Accelerator | "phone")[] = ["apple", "nvidia", "amd", "cpu", "phone"];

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
      o.accelerator = x as Accelerator | "phone";
    } else if (a === "--memory") {
      o.memoryGB = Number(val().replace(/gb$/i, ""));
      if (!(o.memoryGB > 0)) throw new CatalogArgError("--memory is the machine's memory in GB, for example 24");
    } else if (a === "--offline") o.offline = true;
    else if (a === "--all") o.all = true;
    else if (a === "--wide") o.wide = true;
    else if (a.startsWith("--")) throw new CatalogArgError(`unknown option ${a} (see cusp-node models catalog --help)`);
    else o.search = [o.search, a].filter(Boolean).join(" ");
  }
  if (o.memoryGB !== undefined && !o.accelerator) throw new CatalogArgError("--memory needs --accelerator apple, nvidia, amd, cpu or phone");
  if (o.accelerator && o.memoryGB === undefined) throw new CatalogArgError("--accelerator needs --memory <GB>");
  return o;
}

const gb = (x: number) => (x >= 100 ? `${Math.round(x)} GB` : `${Number(x.toFixed(1))} GB`);
const yn = (b: boolean) => (b ? "yes" : "no");

/** The second line under a model: hardware, engine requirements, badges and published scores, when there are any. */
function notes(x: ModelFit, picks: CatalogPick[] = []): string[] {
  const m = x.model;
  const out: string[] = [];
  const pick = picks.find((p) => p.model.id === m.id);
  if (pick) out.push(`catalogue pick for this machine: ${pick.roles.join(", ").toLowerCase()}`);
  if (m.legacy) out.push(`legacy: still fine, but newer models serve the same machines better${m.launch ? " (listed because buyers ask for it by name)" : ""}`);
  if (m.bestFor?.length) out.push(`best for ${m.bestFor.join(", ")}`);
  if (m.caution) out.push(m.caution);
  if (m.benchmarks?.length) out.push(m.benchmarks.map((b) => `${b.name} ${b.score}${b.byMaker ? " (maker's figure)" : ""}`).join(", "));
  if (x.refused) out.push(x.refused);
  if (m.licenceNote) out.push(`licence: ${m.licenceNote.text} ${m.licenceNote.url}`);
  if (m.hardware) out.push(`needs ${m.hardware}`);
  const needs = [m.ollama?.needs && `GGUF: ${m.ollama.needs}`, m.vllm?.needs && `vLLM: ${m.vllm.needs}`, m.mlx?.needs && `MLX: ${m.mlx.needs}`].filter(Boolean);
  out.push(...(needs as string[]));
  if (!x.builds.length) out.push(`no build this machine can run: it is pinned for ${enginesOf(m).join(", ")} (vLLM and SGLang need a Linux GPU, MLX a Mac)`);
  return out;
}

export interface CatalogRow {
  id: string;
  /** The research's roles for it on this machine's memory tier ("Best general", ...), when it is a pick here. */
  pick: string[] | null;
  /** An older model the research no longer picks. */
  legacy: boolean;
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
  /** Output tokens per second on this machine: measured on nodes like it, else estimated; null when it does not fit. */
  tps: number | null;
  tpsSource: "measured" | "estimate" | null;
  measuredNodes: number;
  /** Estimated USDC a day from the last 7 days' paid demand; null without it (see `paidDemand`). */
  earnPerDay: number | null;
  /** Whether the model had paid demand in the last 7 days; null when the gateway was not asked. */
  paidDemand: boolean | null;
  /** The price the estimate uses, USDC per 1M output tokens, and where it came from. */
  priceOut: number;
  priceSource: "providers" | "default";
  notes: string[];
}

const round2 = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);

export function catalogRows(h: MachineShape, f: CatalogFilter = {}, catalog: CatalogModel[] = CATALOG, insights: Insight[] | null = null): CatalogRow[] {
  const picks = catalogPicks(h);
  return catalogFor(h, f, catalog).map((x) => {
    const m = x.model;
    const ins = insights?.find((i) => i.model === m.id);
    const sp = speedFor(x, h, ins);
    const tps = sp?.tps ?? null;
    const priceOut = ins?.price_out_micro ? Number(ins.price_out_micro.median) / 1e6 : Number(DEFAULT_PRICE[m.tier].out);
    const notes0 = notes(x, picks);
    if (sp?.why) notes0.push(sp.why);
    return {
      id: m.id,
      pick: picks.find((p) => p.model.id === m.id)?.roles ?? null,
      legacy: !!m.legacy,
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
      tps,
      tpsSource: sp?.source ?? null,
      measuredNodes: sp?.nodes ?? 0,
      earnPerDay: tps !== null && ins ? round2(earningsPerDay(ins.paid_completion_tokens_7d, ins.live_nodes, tps, priceOut)) : null,
      // A model the gateway has no row for (it lists only what it serves) had no paid demand there either.
      paidDemand: insights ? (ins?.paid_completion_tokens_7d ?? 0) > 0 : null,
      priceOut,
      priceSource: ins?.price_out_micro ? "providers" : "default",
      notes: notes0,
    };
  });
}

const BASE_COLS = ["MODEL", "PARAMS", "FITS", "NEEDS", "DOWNLOAD", "TOK/S", "ENGINES", "TOOLS", "REASONING", "CONTEXT"];

/** The table, grouped by tier, as plain text. USDC/DAY appears when the gateway's demand figures were read. */
export function renderCatalog(rows: CatalogRow[], machine: string): string {
  const earn = rows.some((r) => r.paidDemand !== null);
  const COLS = earn ? [...BASE_COLS.slice(0, 6), "USDC/DAY", ...BASE_COLS.slice(6)] : BASE_COLS;
  const speed = (r: CatalogRow) => (r.tps === null ? "-" : r.tpsSource === "measured" ? String(r.tps) : `${r.tps} est`);
  const usdc = (r: CatalogRow) => (r.tps === null || r.paidDemand === null ? "-" : r.earnPerDay !== null ? (r.earnPerDay < 0.005 ? "<0.01" : `~${r.earnPerDay.toFixed(2)}`) : "no paid demand yet");
  const cells = (r: CatalogRow) => {
    const c = [r.id, r.params, r.fit, gb(r.needGiB), gb(r.downloadGiB), speed(r), r.engines.join(" "), yn(r.tools), yn(r.reasoning), contextLabel(r.contextLength)];
    return earn ? [...c.slice(0, 6), usdc(r), ...c.slice(6)] : c;
  };
  const width = COLS.map((c, i) => Math.max(c.length, ...rows.map((r) => cells(r)[i]!.length)));
  const line = (xs: string[]) => `  ${xs.map((x, i) => (i === xs.length - 1 ? x : x.padEnd(width[i]!))).join("  ")}`.trimEnd();
  const out = [`${CATALOG.length} models in the catalogue, each a pinned build. ${machine}`, ""];
  if (!rows.length) out.push("  no model matches these filters");
  for (const t of TIERS) {
    const mine = rows.filter((r) => r.tier === t);
    if (!mine.length) continue;
    out.push(TIER_LABEL[t], line(COLS));
    for (const r of mine) {
      out.push(line(cells(r)));
      if (r.notes.length) out.push(`      ${r.notes.join("; ")}`);
    }
    out.push("");
  }
  out.push("yes: fits with its full context. tight: the weights fit, so it serves with a shorter context. no: too big here.");
  out.push(`TOK/S: a plain number was measured on CUSP nodes like this one; "est" is estimated from memory bandwidth (on a phone, from a published run).`);
  if (earn) out.push("USDC/DAY: an estimate from the last 7 days of paid demand, split with the nodes serving the model now, at the providers' median price; never more than this machine can generate.");
  // The catalogue's best general pick for this machine, when it is listed and fits; else the generic hint.
  const best = rows.find((r) => r.fit === "yes" && r.pick?.some((x) => /^best general$/i.test(x)));
  out.push(`Serve one: cusp-node quickstart --model ${best ? `${best.id} (the catalogue's best general pick for this machine)` : "<id>"}. Any other model on this machine: cusp-node models publish.`);
  return out.join("\n");
}

export function machineLine(h: MachineShape, hw: Hardware | null, described: boolean): string {
  const g = Math.floor(h.modelMemoryMiB / 1024);
  if (h.phone) return `${described ? "Graded for a phone" : `This phone (${hw?.gpuClass ?? "android"})`} with ${h.phone.ramTierGB} GB of RAM: about ${g} GB for a model, phone models only.`;
  if (described) return `Graded for ${h.accelerator === "apple" ? "a Mac" : h.accelerator === "cpu" ? "a machine without a GPU" : `${h.accelerator === "nvidia" ? "NVIDIA" : "AMD"} GPUs`} with ${g} GB for a model.`;
  return hw ? `This machine (${hw.gpuClass}) has ${g} GB for a model.` : "This machine's hardware was not detected; every model is graded as too big.";
}

/** The header's first line: the machine and the memory a model gets on it. */
export function machineHeader(h: MachineShape, hw: Hardware | null, described: boolean, memoryGB?: number): string {
  const forModel = (mib: number) => {
    const g = mib / 1024;
    return `${g >= 10 ? Math.floor(g) : Number(g.toFixed(1))} GB for a model`;
  };
  const vram = (x: Hardware) => Math.round(x.gpus.reduce((t, g) => t + (g.memoryMiB ?? 0), 0) / 1024);
  const gpuName = (x: Hardware) => {
    const names = [...new Set(x.gpus.map((g) => g.name))];
    return names.length === 1 && x.gpus.length > 1 ? `${x.gpus.length}× ${names[0]}` : names.join(" + ");
  };
  const of = (x: Hardware) =>
    x.accelerator === "apple" ? `${x.gpus[0]?.name ?? x.cpuModel} · ${Math.round(x.ramMiB / 1024)} GB` : x.accelerator === "nvidia" || x.accelerator === "amd" ? `${gpuName(x)} · ${vram(x)} GB VRAM` : `${x.cpuModel} · ${Math.round(x.ramMiB / 1024)} GB RAM, no GPU`;
  if (h.phone) return `${described ? "Android phone" : `This phone (${hw?.gpuClass ?? "android"})`} · ${h.phone.ramTierGB} GB RAM (${forModel(h.modelMemoryMiB)}, phone models only)`;
  if (described && !sameMachine(hw, h.accelerator, memoryGB)) {
    const kind = h.accelerator === "apple" ? "Mac" : h.accelerator === "nvidia" ? "NVIDIA GPUs" : h.accelerator === "amd" ? "AMD GPUs" : "No GPU";
    const mem = h.accelerator === "apple" ? "unified memory" : h.accelerator === "cpu" ? "RAM" : "VRAM";
    return `${kind} · ${memoryGB} GB ${mem} (${forModel(h.modelMemoryMiB)})`;
  }
  return hw ? `${of(hw)} (${forModel(h.modelMemoryMiB)})` : "This machine's hardware was not detected: every model is graded as too big.";
}

/** Whether --accelerator and --memory describe the machine this runs on (then its chip and measured speeds apply). */
export function sameMachine(hw: Hardware | null, accelerator: string, memoryGB?: number): hw is Hardware {
  if (!hw || hw.accelerator !== accelerator || memoryGB === undefined) return false;
  const total = accelerator === "nvidia" || accelerator === "amd" ? hw.gpus.reduce((t, g) => t + (g.memoryMiB ?? 0), 0) / 1024 : hw.ramMiB / 1024;
  return Math.abs(Math.round(total) - memoryGB) <= 1;
}

function shape(a: CatalogArgs, hw: Hardware | null): { h: MachineShape; described: boolean } {
  const described = a.accelerator !== undefined;
  if (!described) return { h: hw ?? { accelerator: "cpu", os: "linux", modelMemoryMiB: 0 }, described };
  if (a.accelerator === "phone") return { h: phoneOf(a.memoryGB!), described };
  const h = machineOf(a.accelerator!, a.memoryGB!);
  // This machine, described: its chip names the memory bandwidth and the nodes like it.
  return { h: sameMachine(hw, a.accelerator!, a.memoryGB) && hw.gpuClass ? { ...h, gpuClass: hw.gpuClass } : h, described };
}

/** The default view, from every model the filters match (all grades). */
export function defaultView(all: CatalogRow[], h: MachineShape, a: CatalogArgs, machine: string, term: Term): string {
  const phoneView = !!h.phone || a.tier === "phone";
  // On a phone a computer model is not offered at all; elsewhere phone models wait for --tier phone.
  const offered = h.phone ? all.filter((r) => !r.notes.some((n) => /made for computers/.test(n))) : phoneView ? all : all.filter((r) => r.tier !== "phone");
  const grades = a.fits ?? (a.all ? (["yes", "tight", "no"] as Fit[]) : (["yes", "tight"] as Fit[]));
  const noEngine = (r: CatalogRow) => r.fit === "no" && r.build === null;
  const shown = offered.filter((r) => grades.includes(r.fit) && (a.all || a.fits?.includes("no") || !noEngine(r)));
  const filtered = !!(a.fits || a.tier || a.engine || a.search);
  const yes = offered.filter((r) => r.fit === "yes").length;
  const tight = offered.filter((r) => r.fit === "tight").length;
  return renderDefault(shown, CATALOG, {
    columns: term.columns,
    color: term.color,
    machine,
    summary: `${CATALOG.length} models in the catalogue: ${yes} fit this ${h.phone ? "phone" : "machine"}${tight ? `, ${tight} more fit tight` : ""}${filtered ? ` (of those matching the filters)` : ""}`,
    recommended: filtered ? [] : recommended(h, offered, CATALOG),
    hidden: {
      bigger: offered.filter((r) => !shown.includes(r) && !noEngine(r)).length,
      engines: offered.filter((r) => !shown.includes(r) && noEngine(r)).length,
      phone: phoneView ? 0 : all.filter((r) => r.tier === "phone").length,
    },
    all: !!a.all,
    phone: !!h.phone,
  });
}

export async function catalogMain(argv: string[], hw: Hardware | null, out: (s: string) => void, json: boolean, getInsights: (() => Promise<Insight[] | null>) | null = null, term: Term = PIPED): Promise<number> {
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
  const { h, described } = shape(a, hw);
  const insights = a.offline || !getInsights ? null : await getInsights();
  if (json || a.wide) {
    const rows = catalogRows(h, a, CATALOG, insights);
    out(json ? JSON.stringify(rows) : renderCatalog(rows, machineLine(h, hw, described)));
    return 0;
  }
  const all = catalogRows(h, { tier: a.tier, engine: a.engine, search: a.search }, CATALOG, insights);
  out(defaultView(all, h, a, machineHeader(h, hw, described, a.memoryGB), term));
  return 0;
}

export const INFO_HELP = `cusp-node models info <model>: one catalogue model in full

<model> is its id (qwen/qwen3.5-9b), the part after the slash, its name or its Ollama name.
  --accelerator <a> --memory <GB>   grade it for another machine
  --offline                         do not ask the gateway for measured speeds and demand
  --json                            the model's catalogue row as JSON
`;

/** `cusp-node models info <model>`: the detail card. */
export async function infoMain(argv: string[], hw: Hardware | null, out: (s: string) => void, json: boolean, getInsights: (() => Promise<Insight[] | null>) | null = null, term: Term = PIPED): Promise<number> {
  if (argv.includes("--help") || argv.includes("help")) {
    out(INFO_HELP);
    return 0;
  }
  let a: CatalogArgs;
  try {
    a = parseCatalogArgs(argv);
  } catch (e) {
    if (!(e instanceof CatalogArgError)) throw e;
    out(json ? JSON.stringify({ error: e.message }) : `${e.message}\n\n${INFO_HELP}`);
    return 2;
  }
  if (!a.search) {
    out(INFO_HELP);
    return 2;
  }
  const found = findForInfo(a.search, CATALOG);
  if (found.length !== 1) {
    const msg = found.length ? `${found.length} models match "${a.search}": ${found.map((m) => m.id).join(", ")}. Name one.` : `no catalogue model matches "${a.search}". See cusp-node models catalog --all`;
    out(json ? JSON.stringify({ error: msg }) : msg);
    return found.length ? 2 : 1;
  }
  const m = found[0]!;
  const { h, described } = shape(a, hw);
  const insights = a.offline || !getInsights ? null : await getInsights();
  const row = catalogRows(h, {}, [m], insights)[0]!;
  if (json) {
    out(JSON.stringify(row));
    return 0;
  }
  const where = h.phone ? "This phone" : described && !sameMachine(hw, h.accelerator, a.memoryGB) ? "That machine" : h.accelerator === "apple" ? "This Mac" : "This machine";
  out(renderInfo(m, row, h, { machineName: where, insightsRead: insights !== null }, term));
  return 0;
}
