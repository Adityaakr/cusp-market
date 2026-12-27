/**
 * The terminal views of `cusp-node models catalog` and `models info`: the default view (what this machine should serve,
 * then one compact table of the models that fit), and one model's detail card. Plain text with optional colour; no
 * node: imports, since the site imports catalog-cmd.ts, which imports this.
 */
import { makerOf } from "../../../lib/cusp/makers";
import type { CatalogRow } from "./catalog-cmd";
import { contextLabel, fitOf, machineTier, paramsLabel, type CatalogModel, type MachineShape, type ModelFit } from "./models";

// ---------------------------------------------------------------- text helpers

/** Display width of a string: every character here is one column (★ · ~ … and ASCII). */
const width = (s: string) => [...s].length;

/** Cut to `n` columns, ending in … when cut. */
export function clip(s: string, n: number): string {
  if (n <= 0) return "";
  const cs = [...s];
  return cs.length <= n ? s : `${cs.slice(0, Math.max(0, n - 1)).join("")}…`;
}

const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - width(s)));
const padStart = (s: string, n: number) => " ".repeat(Math.max(0, n - width(s))) + s;

export interface Paint {
  green: (s: string) => string;
  yellow: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
}

const ansi = (code: string) => (s: string) => (s ? `\x1b[${code}m${s}\x1b[0m` : s);
export const paint = (color: boolean): Paint =>
  color ? { green: ansi("32"), yellow: ansi("33"), dim: ansi("2"), bold: ansi("1") } : { green: (s) => s, yellow: (s) => s, dim: (s) => s, bold: (s) => s };

// ---------------------------------------------------------------- cells

/** `9.7B`, or `35B·3B act` for a mixture of experts. */
export function sizeCell(m: Pick<CatalogModel, "paramsB" | "activeParamsB">): string {
  const n = (x: number) => (x >= 1000 ? `${Number((x / 1000).toFixed(1))}T` : `${x < 10 && !Number.isInteger(x) ? x.toFixed(1) : Math.round(x)}B`);
  return m.activeParamsB ? `${n(m.paramsB)}·${n(m.activeParamsB)} act` : n(m.paramsB);
}

const gbCell = (x: number) => (x >= 100 ? `${Math.round(x)} GB` : `${Number(x.toFixed(1))} GB`);

/** `13` measured on CUSP nodes like this one, `~13` estimated, `-` when it does not run here. */
export const tpsCell = (r: Pick<CatalogRow, "tps" | "tpsSource">) => (r.tps === null ? "-" : r.tpsSource === "measured" ? String(r.tps) : `~${r.tps}`);

const TAG: Record<string, string> = { general: "general", coding: "code", reasoning: "reason", tiny: "fast", vision: "vision", translation: "translate", agents: "agents" };
const TAG_ORDER = ["general", "coding", "reasoning", "tiny", "vision", "translation", "agents"];
/** Short tags, most important first: general code reason fast vision translate. */
export const goodFor = (m: Pick<CatalogModel, "bestFor">) =>
  [...(m.bestFor ?? [])].sort((a, b) => TAG_ORDER.indexOf(a) - TAG_ORDER.indexOf(b)).map((b) => TAG[b] ?? b).join(" ");

/** The notes a `!` stands for: beta, legacy, a licence condition, an engine or hardware requirement. */
export function flagNotes(m: CatalogModel): string[] {
  const out: string[] = [];
  if (m.caution) out.push(m.caution);
  if (m.legacy) out.push(`Legacy: still fine, but newer models serve the same machines better${m.launch ? " (listed because buyers ask for it by name)" : ""}.`);
  if (m.licenceNote) out.push(`Licence: ${m.licenceNote.text}`);
  if (m.hardware) out.push(`Needs ${m.hardware}.`);
  for (const [k, b] of [["GGUF", m.ollama], ["vLLM", m.vllm], ["MLX", m.mlx]] as const) if (b?.needs) out.push(`${k}: ${b.needs}`);
  return out;
}

// ---------------------------------------------------------------- what to serve

export interface Recommended {
  role: string;
  row: CatalogRow;
}

const ROLES: { role: string; pick: RegExp; tag: string }[] = [
  { role: "General", pick: /best general/i, tag: "general" },
  { role: "Coding", pick: /best coding/i, tag: "coding" },
  { role: "Reasoning", pick: /best reasoning/i, tag: "reasoning" },
  { role: "Fast", pick: /tiny|fast/i, tag: "tiny" },
  { role: "Vision", pick: /multimodal|vision/i, tag: "vision" },
  { role: "Translation", pick: /translation/i, tag: "translation" },
];

const aa = (m: CatalogModel) => m.benchmarks?.find((b) => /^Artificial Analysis Intelligence Index/i.test(b.name))?.score ?? null;

/**
 * One model per role for this machine, from the models research's picks for its memory tier (on a phone, for its RAM
 * size), among the models that fit with their full context. A role the research has no fitting pick for here gets the
 * best fitting model the catalogue badges for it (by the Artificial Analysis index, then size); a role with neither is
 * left out. Never a legacy model.
 */
export function recommended(h: MachineShape, rows: CatalogRow[], catalog: CatalogModel[]): Recommended[] {
  const tier = machineTier(h);
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const ok = rows.filter((r) => r.fit === "yes" && !r.legacy && byId.has(r.id));
  const pickFor = (r: CatalogRow, re: RegExp): number | null => {
    let best: number | null = null;
    for (const p of byId.get(r.id)!.picks ?? []) {
      if (h.phone) {
        // Phone picks name a RAM size ("8 GB: best general"): the biggest one this phone has.
        const gbm = /^(\d+) GB: (.*)$/.exec(p.role);
        const gb = gbm ? Number(gbm[1]) : 0;
        if (p.tier === "phone" && gb <= h.phone.ramTierGB && re.test(gbm ? gbm[2]! : p.role)) best = Math.max(best ?? -1, gb);
      } else if (p.tier === tier && re.test(p.role)) best = 0;
    }
    return best;
  };
  const out: Recommended[] = [];
  for (const { role, pick, tag } of ROLES) {
    const picked = ok.map((r) => ({ r, k: pickFor(r, pick) })).filter((x) => x.k !== null).sort((a, b) => b.k! - a.k!)[0]?.r;
    const badged = ok
      .filter((r) => (byId.get(r.id)!.bestFor ?? []).includes(tag as never) && !byId.get(r.id)!.caution)
      .sort((a, b) => (aa(byId.get(b.id)!) ?? -1) - (aa(byId.get(a.id)!) ?? -1) || b.paramsB - a.paramsB)[0];
    const row = picked ?? badged;
    if (row) out.push({ role, row });
  }
  return out;
}

// ---------------------------------------------------------------- the default view

export interface ViewOptions {
  /** Terminal columns: every line fits in them. */
  columns: number;
  color: boolean;
  /** The header's two lines. */
  machine: string;
  summary: string;
  /** Shown only in the plain default view (no filter given). */
  recommended: Recommended[];
  /** What the default list leaves out, for the footer. */
  hidden: { bigger: number; engines: number; phone: number };
  /** Whether --all is on (the footer then offers nothing more). */
  all: boolean;
  /** Graded for a phone. */
  phone?: boolean;
}

const SERVE = (id: string) => `cusp-node quickstart --model ${id}`;

/** The "Recommended for this machine" box: one line per role, the command beside it when it fits, else under it. */
function box(rec: Recommended[], byId: Map<string, CatalogModel>, o: ViewOptions, p: Paint): string[] {
  if (!rec.length) return [];
  const inner = Math.max(40, o.columns - 4);
  const roleW = Math.max(...rec.map((x) => width(x.role)));
  const lines: { text: string; color: (s: string) => string; keep?: boolean }[] = [];
  const nameW = Math.min(24, Math.max(...rec.map((x) => width(x.row.label))));
  for (const { role, row } of rec) {
    const facts = `${padStart(gbCell(row.downloadGiB), 6)}  ${padStart(tpsCell(row), 4)} tok/s`;
    const head = `${pad(role, roleW)}  ${pad(clip(row.label, nameW), nameW)}  ${facts}`;
    const cmd = SERVE(row.id);
    if (width(head) + 3 + width(cmd) <= inner) lines.push({ text: `${head}   ${cmd}`, color: (s) => s });
    else {
      lines.push({ text: head, color: (s) => s });
      // A command is never cut: on a very narrow terminal the box grows past the edge instead.
      lines.push({ text: `${" ".repeat(roleW + 2)}${cmd}`, color: p.dim, keep: true });
    }
  }
  const title = ` Recommended for this ${o.phone ? "phone" : "machine"} `;
  const w = Math.max(Math.min(inner, Math.max(...lines.map((l) => width(l.text)), width(title))), ...lines.filter((l) => l.keep).map((l) => width(l.text)));
  const out = [`╭─${p.bold(title)}${"─".repeat(Math.max(0, w - width(title) + 1))}╮`];
  for (const l of lines) out.push(`│ ${l.color(pad(l.keep ? l.text : clip(l.text, w), w))} │`);
  out.push(`╰${"─".repeat(w + 2)}╯`);
  void byId;
  return out;
}

/**
 * The default `models catalog` view: a two-line header, the recommended box, one compact table (fits first, then
 * tight; within each the recommended in role order, then the largest first, legacy last), and a footer that says what was left out and where the details are.
 */
export function renderDefault(rows: CatalogRow[], catalog: CatalogModel[], o: ViewOptions): string {
  const p = paint(o.color);
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const starred = new Set(o.recommended.map((x) => x.row.id));
  // Recommended models first, in role order (General, Coding, ...).
  const roleRank = (id: string) => (starred.has(id) ? o.recommended.findIndex((x) => x.row.id === id) : o.recommended.length);
  const FIT = { yes: 0, tight: 1, no: 2 } as const;
  const sorted = [...rows].sort(
    (a, b) =>
      FIT[a.fit] - FIT[b.fit] ||
      roleRank(a.id) - roleRank(b.id) ||
      Number(a.legacy) - Number(b.legacy) ||
      // Few models have an independent index score, so the rest go largest first: size is the fairer proxy.
      b.paramsB - a.paramsB ||
      a.id.localeCompare(b.id),
  );
  const earn = sorted.some((r) => r.paidDemand === true);
  const out: string[] = [p.bold(clip(o.machine, o.columns)), clip(o.summary, o.columns), ""];
  out.push(...box(o.recommended, byId, o, p));
  if (o.recommended.length) out.push("");

  if (!sorted.length) out.push("  No model in the catalogue fits these filters on this machine.");
  else {
    // Fixed columns, then the model name and its tags share what is left.
    const sizeW = Math.max(4, ...sorted.map((r) => width(sizeCell(byId.get(r.id)!))));
    const dlW = Math.max(8, ...sorted.map((r) => width(gbCell(r.downloadGiB))));
    const tpsW = 5;
    const earnW = earn ? 8 : 0;
    const usdc = (r: CatalogRow) => (r.earnPerDay === null ? "-" : r.earnPerDay < 0.005 ? "<0.01" : `~${r.earnPerDay.toFixed(2)}`);
    // " ★ " + name + 2 + size + 2 + download + 2 + tok/s (+ 2 + USDC/day) + 2 + tags + 2 + "!"
    const fixed = 3 + 2 + sizeW + 2 + dlW + 2 + tpsW + (earn ? 2 + earnW : 0) + 2 + 2 + 1;
    const free = Math.max(20, o.columns - fixed);
    const longestName = Math.max(5, ...sorted.map((r) => width(r.label)));
    const longestTags = Math.max(8, ...sorted.map((r) => width(goodFor(byId.get(r.id)!))));
    // The tags get up to 45% (they are short words), the name the rest; slack on either side goes to the other.
    let tagW = Math.min(longestTags, Math.max(12, Math.floor(free * 0.45)));
    const nameW = Math.max(12, Math.min(longestName, free - tagW));
    tagW = Math.max(8, Math.min(longestTags, free - nameW));
    const line = (c: string[]) => {
      const [mark, name, size, dl, tps, usd, tags, flag] = c as [string, string, string, string, string, string, string, string];
      return ` ${mark} ${pad(clip(name, nameW), nameW)}  ${padStart(size, sizeW)}  ${padStart(dl, dlW)}  ${padStart(tps, tpsW)}${earn ? `  ${padStart(usd, earnW)}` : ""}  ${pad(clip(tags, tagW), tagW)}  ${flag}`.trimEnd();
    };
    out.push(p.dim(line([" ", "Model", "Size", "Download", "Tok/s", "USDC/day", "Good for", "!"])));
    for (const r of sorted) {
      const m = byId.get(r.id)!;
      const mark = starred.has(r.id) ? "★" : r.fit === "tight" ? "~" : " ";
      const text = line([mark, r.label, sizeCell(m), gbCell(r.downloadGiB), tpsCell(r), usdc(r), goodFor(m), flagNotes(m).length ? "!" : " "]);
      out.push(r.legacy || r.fit === "no" ? p.dim(text) : r.fit === "tight" ? p.yellow(text) : starred.has(r.id) ? p.green(text) : text);
    }
  }
  out.push("");
  const left: string[] = [];
  if (o.hidden.bigger) left.push(`${o.hidden.bigger} more ${o.hidden.bigger === 1 ? "needs" : "need"} a bigger machine`);
  if (o.hidden.engines) left.push(`${o.hidden.engines} ${o.hidden.engines === 1 ? "needs" : "need"} an engine this machine lacks`);
  if (left.length && !o.all) out.push(clip(`+ ${left.join(", ")} - add --all`, o.columns));
  if (o.hidden.phone && !o.all) out.push(clip(`+ ${o.hidden.phone} phone models - add --tier phone`, o.columns));
  const legend = ["★ recommended", "~ tight: shorter context", "~13 estimated tok/s", "! see info", ...(earn ? ["USDC/day: last 7 days' paid demand"] : [])];
  // As much of the legend as fits on one line, whole items only.
  let lg = "";
  for (const item of legend) if (width(lg ? `${lg}   ${item}` : item) <= o.columns) lg = lg ? `${lg}   ${item}` : item;
  out.push(p.dim(lg));
  out.push(clip(`Details: cusp-node models info <model>${o.columns >= 70 ? "   All columns: --wide" : ""}`, o.columns));
  return out.join("\n");
}

// ---------------------------------------------------------------- one model

export interface InfoContext {
  machineName: string;
  insightsRead: boolean;
}

/** Find a model by id, by the part after the slash, by its Ollama name or by its display name. */
export function findForInfo(q: string, catalog: CatalogModel[]): CatalogModel[] {
  const s = q.trim().toLowerCase();
  const exact = catalog.filter(
    (m) => m.id.toLowerCase() === s || m.id.split("/")[1]!.toLowerCase() === s || m.label.toLowerCase() === s || m.ollama?.pull.toLowerCase() === s,
  );
  if (exact.length) return exact;
  return catalog.filter((m) => `${m.id} ${m.label}`.toLowerCase().includes(s));
}

/** Memory a model gets, as the header says it: whole GB from 10 up. */
export const haveCell = (g: number) => `${g >= 10 ? Math.floor(g) : Number(g.toFixed(1))} GB`;

const LONG: Record<string, string> = { tiny: "fast and small" };

const why = (x: ModelFit, have: number): string => {
  if (x.refused) return x.refused;
  if (!x.best) return `no build this machine can run: it is pinned for ${[x.model.vllm && "vLLM / SGLang (a Linux GPU)", x.model.mlx && "MLX (a Mac)"].filter(Boolean).join(" and ") || "other engines"}`;
  const b = x.best;
  const what = `the ${b.build === "ollama" ? "GGUF" : b.build === "vllm" ? "vLLM" : "MLX"} build (${b.quantization}) needs ${gbCell(b.needGiB)} with its full context, ${gbCell(b.weightsGiB)} for the weights alone; this machine has ${haveCell(have)} for a model`;
  return x.fit === "yes" ? `fits: ${what}` : x.fit === "tight" ? `tight: ${what}, so it serves with a shorter context` : `too big: ${what}`;
};

/** The `models info` card. */
export function renderInfo(m: CatalogModel, row: CatalogRow, h: MachineShape, ctx: InfoContext, o: { columns: number; color: boolean }): string {
  const p = paint(o.color);
  const x = fitOf(m, h);
  const L = 14;
  const out: string[] = [];
  const field = (k: string, v: string | string[]) => {
    const vs = Array.isArray(v) ? v : [v];
    vs.forEach((s, i) => out.push(`${i === 0 ? p.dim(pad(k, L)) : " ".repeat(L)}${s}`));
  };
  out.push(`${p.bold(m.label)}  ${p.dim(m.id)}`, "");
  field("Maker", makerOf(m.id).name);
  field("Size", `${paramsLabel(m)} parameters, ${contextLabel(m.contextLength)} context${m.tools ? ", tool calls" : ""}${m.reasoning ? ", reasoning" : ""}`);
  const fitText = why(x, x.haveGiB);
  field(ctx.machineName, x.fit === "yes" ? p.green(fitText) : x.fit === "tight" ? p.yellow(fitText) : fitText);
  field("Download", row.downloadGiB ? `${gbCell(row.downloadGiB)}${x.best ? ` (${x.best.build === "ollama" ? "GGUF" : x.best.build === "vllm" ? "vLLM" : "MLX"} ${x.best.quantization})` : ""}` : "-");
  field("Speed", row.tps === null ? "does not run here" : row.tpsSource === "measured" ? `${row.tps} tok/s, measured on ${row.measuredNodes} CUSP ${row.measuredNodes === 1 ? "node" : "nodes"} like this one` : `~${row.tps} tok/s, estimated${h.phone ? " from a published phone run" : " from this machine's memory bandwidth"}`);
  if (ctx.insightsRead && row.tps !== null)
    field("Earnings", row.earnPerDay !== null ? `${row.earnPerDay < 0.005 ? "under 0.01" : `about ${row.earnPerDay.toFixed(2)}`} USDC a day, estimated from the last 7 days' paid demand` : "no paid demand yet");
  if (m.bestFor?.length) field("Good for", [...m.bestFor].sort((a, b) => TAG_ORDER.indexOf(a) - TAG_ORDER.indexOf(b)).map((b) => LONG[b] ?? b).join(", "));
  if (m.benchmarks?.length) field("Scores", m.benchmarks.map((b) => `${b.name} ${b.score} (${b.byMaker ? "the maker's figure" : "independent"})  ${p.dim(b.source)}`));
  const builds: string[] = [];
  if (m.ollama) builds.push(`${(m.ollama.engines ?? ["ollama", "llama.cpp"]).map((e) => (e === "ollama" ? "Ollama" : e)).join(", ")}: ${m.ollama.pull} (${m.ollama.quantization}), ${gbCell(m.ollama.downloadGiB)} download, needs ${gbCell(m.ollama.needGiB)}${m.ollama.needs ? `; ${m.ollama.needs}` : ""}`);
  if (m.vllm) builds.push(`vLLM, SGLang: ${m.vllm.repo} ${m.vllm.quantization}, ${gbCell(m.vllm.weightsGiB)} weights, needs ${gbCell(m.vllm.needGiB)}${m.vllm.needs ? `; ${m.vllm.needs}` : ""}`);
  if (m.mlx) builds.push(`MLX: ${m.mlx.repo} ${m.mlx.quantization}, ${gbCell(m.mlx.downloadGiB)} download, needs ${gbCell(m.mlx.needGiB)}${m.mlx.needs ? `; ${m.mlx.needs}` : ""}`);
  field("Engines", builds.length ? builds : ["none pinned"]);
  const repo = m.vllm?.repo ?? m.mlx?.repo ?? /^hf\.co\/([^:]+)/.exec(m.ollama?.pull ?? "")?.[1];
  field("Licence", [m.licence, ...(m.licenceNote ? [m.licenceNote.text] : []), p.dim(m.licenceNote?.url ?? (repo ? `https://huggingface.co/${repo}` : ""))].filter(Boolean));
  const notes = [...(m.caution ? [m.caution] : []), ...(m.legacy ? [flagNotes({ ...m, caution: undefined, licenceNote: undefined, hardware: undefined, ollama: null, vllm: null, mlx: null })[0]!] : []), ...(m.hardware ? [`Needs ${m.hardware}.`] : [])];
  if (notes.length) field("Notes", notes);
  field("Serve", x.fit === "no" ? `${SERVE(m.id)}  ${p.dim("(on a machine it fits)")}` : SERVE(m.id));
  void row.tier;
  return out.map((l) => l.replace(/\s+$/, "")).join("\n");
}
