/**
 * Import researched models into both catalogues: the installer's (node/install/src/catalog-imported.ts) and the
 * gateway's (api/src/catalog/imported.ts), from one research file, so the two always agree.
 *
 *   npx tsx scripts/import-catalogue.ts --research catalog.json --cache DIR [--report report.json] [--only id,id]
 *
 * The independent re-check's corrections (scripts/catalogue-recheck.ts) are applied to the research file first.
 *
 * Nothing is taken on trust. Each build is rebuilt from its pinned Hugging Face commit with the registry's own
 * `buildManifest` (every LFS sha256 read from the tree, every small file downloaded and checked against its git blob
 * id), and is kept only when the commit is the one researched and the weight bytes match. A build that fails any check
 * is left out and named in the report. Manifests are cached in DIR by repo, commit and file, so a rerun only fetches
 * what is new. Requests are paced under the Hub's anonymous limit.
 *
 * Kept: models listed (or legacy: fine, just beaten), not gated, licence not excluded, and not already hand-written in
 * the catalogue. The gateway needs no change to list them; providers serve one once CUSP registers its builds on chain
 * (scripts/register-catalogue.ts).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { buildManifest, HubClient, HubError } from "../../gateway/src/registry/hub";
import type { ModelManifest } from "../../gateway/src/registry/manifest";
import { ADDED, applyRecheck, type Extra } from "./catalogue-recheck";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

// ------------------------------------------------------------------ research file shape (only what is read)

interface RBuild {
  engine: string;
  format?: string;
  quant: string;
  repo: string;
  commit: string;
  files?: string[];
  bytes: number | null;
  need_gb?: number;
  min_engine?: string;
}
interface RModel {
  id: string;
  name: string;
  author: string;
  hf_repo: string;
  licence: { id: string; name?: string | null; link?: string | null; gated?: boolean | string; restrictions?: string | null };
  model_type: string | null;
  params_total_b: number | null;
  params_active_b: number | null;
  moe: boolean;
  context_length: number;
  modalities?: string[];
  supports: { tools: boolean; reasoning: boolean };
  engines: { vllm: boolean; sglang: boolean; llama_cpp: boolean; mlx: boolean; min_engine?: string; note?: string };
  kv_cache?: { gb_at_8k?: number };
  recommended: { gguf?: RBuild | null; mlx?: RBuild | null; vllm?: RBuild | null };
  tier: string | null;
  roles?: string[];
  benchmarks?: Record<string, unknown> & { sources?: { metric?: string; url?: string; note?: string }[] };
  aa_intelligence?: { score: number; index: string } | null;
  status: string;
  licence_review?: { verdict?: string; source_url?: string } | null;
  datacentre_fit?: Record<string, unknown> | null;
  phone?: { fits?: Record<string, unknown> } | null;
  rank?: number;
  picks?: { tier: string; role: string }[];
}

interface RPhone {
  hf_repo: string;
  ram_need_gb_4k: number;
  fits: Record<string, boolean>;
  tok_s?: { device: string; soc?: string; runtime: string; quant?: string; decode_tok_s: number; source_url: string; vendor?: boolean }[];
}

// ------------------------------------------------------------------ the Hub, paced and cached

const research = arg("research");
const cacheDir = arg("cache");
if (!research || !cacheDir) throw new Error("usage: import-catalogue.ts --research catalog.json --cache DIR [--report report.json]");
mkdirSync(cacheDir, { recursive: true });
const PACE_MS = Number(process.env.HF_PACE_MS ?? 700);
let last = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const paced = async (url: string, init?: RequestInit): Promise<Response> => {
  for (let attempt = 0; ; attempt++) {
    const wait = last + PACE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const r = await fetch(url, init);
    if (r.status !== 429 && r.status < 500) return r;
    if (attempt >= 6) return r;
    const s = Number(r.headers.get("retry-after")) || 60 * (attempt + 1);
    process.stderr.write(`  HTTP ${r.status}, waiting ${s}s\n`);
    await sleep(s * 1000);
  }
};
const hub = new HubClient(paced);

async function manifest(repo: string, commit: string, file?: string): Promise<ModelManifest> {
  const key = join(cacheDir!, `${repo.replace(/\//g, "__")}@${commit}${file ? `#${file.replace(/\//g, "__")}` : ""}.json`);
  if (existsSync(key)) return JSON.parse(readFileSync(key, "utf8")) as ModelManifest;
  const m = await buildManifest(hub, repo, commit, file ? { ggufFile: file } : {});
  writeFileSync(key, JSON.stringify(m));
  return m;
}

/**
 * The vision file (mmproj) llama.cpp and Ollama load next to an image model's GGUF, from the repo's file list at the
 * pinned commit: Q8_0 when the repo has one, else BF16, else its only one. Its bytes count in the memory the build needs.
 */
async function visionFile(repo: string, commit: string): Promise<{ path: string; bytes: number } | null> {
  const key = join(cacheDir!, `${repo.replace(/\//g, "__")}@${commit}.tree.json`);
  const tree = existsSync(key) ? (JSON.parse(readFileSync(key, "utf8")) as { path: string; size: number }[]) : (await hub.tree(repo, commit)).filter((e) => e.type === "file").map((e) => ({ path: e.path, size: e.lfs?.size ?? e.size }));
  if (!existsSync(key)) writeFileSync(key, JSON.stringify(tree));
  const mm = tree.filter((f) => !f.path.includes("/") && /mmproj/i.test(f.path) && /\.gguf$/i.test(f.path));
  const pick = mm.find((f) => /q8_0/i.test(f.path)) ?? mm.find((f) => /bf16/i.test(f.path)) ?? (mm.length === 1 ? mm[0] : undefined);
  return pick ? { path: pick.path, bytes: pick.size } : null;
}

// ------------------------------------------------------------------ mapping

const GiB = 1024 ** 3;
const gib = (gb: number) => Math.round(((gb * 1e9) / GiB) * 10) / 10;
const ceilGib = (gb: number) => Math.ceil(((gb * 1e9) / GiB) * 10) / 10;

/** Tiers by the memory a model needs (the research file's tiers) mapped to the catalogue's size classes. */
function tierOf(m: RModel): "phone" | "small" | "desktop" | "workstation" | "datacentre" {
  const t = (m.tier ?? "").toLowerCase();
  if (t.startsWith("phone")) return "phone";
  if (t.startsWith("8gb-gpu") || t.startsWith("16gb") || t.startsWith("32gb")) return "desktop";
  if (t.startsWith("8gb")) return "small";
  if (t.startsWith("64gb") || t.startsWith("128gb")) return "workstation";
  return "datacentre";
}

const PARAMS_FROM_NAME = (m: RModel) => Number(/(\d+(?:\.\d+)?)b\b/i.exec(m.id)?.[1] ?? NaN);

const LICENCE_LABEL: Record<string, string> = { "apache-2.0": "Apache-2.0", mit: "MIT" };
const licenceOf = (m: RModel) => (m.licence.id === "other" ? (m.licence.name ?? "other") : m.licence.id);

/**
 * What a licence asks of someone serving the model for pay, in plain words, for every licence the owner chose to list
 * with conditions (licence_review "list-with-notice", or conditions in the licence record). Read from the licence
 * texts the research quotes; the link goes to the licence at the pinned commit.
 */
const LICENCE_NOTES: [match: RegExp, text: (m: RModel) => string][] = [
  [/^moonshotai\/kimi-k3\.1-pro$/, () => 'Serving it as a paid API is free under US$20M revenue in 12 months, counting affiliates; above that, the licence needs a separate agreement with Moonshot AI. Above 100M monthly users or US$20M monthly revenue, the product must prominently show "Kimi K3.1-Pro".'],
  [/^moonshotai\/kimi-k3/, () => "Serving it as a paid API is free under US$20M revenue in 12 months, counting affiliates; above that, the licence needs a separate agreement with Moonshot AI."],
  [/^moonshotai\/kimi-k2/, (m) => `Above 100M monthly users or US$20M monthly revenue, the product serving it must show the name "${m.name}".`],
  [/^zai-org\/glm-5\.4$/, () => "Operators with more than US$1B revenue in 12 months must pass a Z.AI security review before serving it."],
  [/^zai-org\/glm-5\.3$/, () => "Operators with more than US$10B revenue in 12 months must pass a Z.AI security review before serving it."],
  [/^minimaxai\/minimax-m3/, (m) => `Show "Built with ${m.name}" and send MiniMax a one-time notice; above US$20M yearly revenue, get MiniMax's written authorisation first.`],
  [/^mistralai\/(mistral-medium|devstral-2-123b)/, () => "No rights for a company with more than US$20M monthly revenue (a Mistral commercial licence instead); keep the attribution notice."],
  [/^qwen\/qwen3\.8-2\.4t/, () => "Serving it as a paid API above US$50M revenue in 12 months needs a separate Qwen licence; keep the model name shown."],
  [/^liquidai\//, () => "Commercial use is licensed only for companies under US$10M yearly revenue, counting affiliates."],
  [/^tencent\/hy4/, () => "A paid API above US$50M revenue in 12 months or 100M monthly users needs a separate written licence from Tencent."],
  [/^nvidia\/nvidia-nemotron-3-(nano|super)-/, () => "NVIDIA Open Model License: commercial use is allowed; pass its licence text and notices on with the model."],
  [/^xiaomimimo\/mimo-v2\.6-pro/, () => "MIT. The card adds use restrictions, including no military use, that are not part of the licence but are Xiaomi's stated terms."],
  [/^thinkingmachines\/inkling(-2-mini|-small|-2-small)?$/, () => "Apache-2.0, plus a model use policy that binds whoever serves it: no weapons, cyberweapons or automated decisions about people's rights, and tell users its known limits."],
];

function licenceNote(m: RModel, x?: Extra): { text: string; url: string } | undefined {
  if (x?.licence) return { text: x.licence.note, url: x.licence.url };
  const hit = LICENCE_NOTES.find(([re]) => re.test(m.id));
  const url = m.licence_review?.source_url ?? m.licence.link ?? `https://huggingface.co/${m.hf_repo}`;
  if (hit) return { text: hit[1](m), url };
  if (m.licence_review?.verdict === "list-with-notice") throw new Error(`${m.id}: listed with a licence notice, but no note is written for it in LICENCE_NOTES`);
  return undefined;
}

/** vLLM tool parsers whose names have been stable for a long time; anything else: no parser named. */
function toolParser(m: RModel): string | null {
  if (!m.supports.tools) return null;
  if (m.id.startsWith("qwen/")) return "hermes";
  if (m.id.startsWith("openai/gpt-oss")) return "openai";
  if (m.id.startsWith("mistralai/")) return "mistral";
  if (m.id.startsWith("ibm-granite/")) return "granite";
  return null;
}

const BEST: Record<string, string> = { general: "general", coding: "coding", reasoning: "reasoning", agents: "agents", tiny: "tiny", multimodal: "vision", translation: "translation" };

/** Research picks whose role ("Best general", "Best coding", ...) the model's corrected roles still include. */
const picksOf = (m: RModel): { tier: string; role: string }[] =>
  (m.picks ?? []).filter((p) => {
    const kind = /^best (general|reasoning|coding)$/i.exec(p.role)?.[1]?.toLowerCase();
    return !kind || (m.roles ?? []).includes(kind);
  }).map((p) => ({ tier: p.tier, role: p.role }));

const BENCH: [key: string, name: string][] = [
  ["swe_bench_verified", "SWE-bench Verified"],
  ["gpqa_diamond", "GPQA Diamond"],
  ["livecodebench", "LiveCodeBench"],
  ["aime", "AIME"],
  ["hle", "Humanity's Last Exam"],
];

/** Scores measured by someone other than the model's maker: Artificial Analysis, LiveBench, LMArena, public bench data. */
const independent = (url: string) => /^https:\/\/(artificialanalysis\.ai|livebench\.ai|lmarena\.ai|huggingface\.co\/datasets\/|github\.com\/john-rocky\/)/.test(url);

function benchmarks(m: RModel): { name: string; score: number; source: string; byMaker?: true }[] {
  const b = m.benchmarks ?? {};
  const sources = (b.sources ?? []).filter((s) => typeof s.url === "string" && s.url.startsWith("https://"));
  const sourceFor = (key: string) => (sources.find((s) => (s.metric ?? "").toLowerCase().includes(key.replace(/_/g, " ").split(" ")[0]!)) ?? sources.find((s) => (s.metric ?? "").toLowerCase().replace(/[^a-z]/g, "").includes(key.replace(/_/g, ""))) ?? sources.find((s) => /^(all|benchmarks|all benchmarks|vendor|report)$/i.test(s.metric ?? "")))?.url;
  const out: { name: string; score: number; source: string; byMaker?: true }[] = [];
  for (const [key, name] of BENCH) {
    const v = b[key];
    const score = typeof v === "number" ? v : v && typeof v === "object" && typeof (v as { score?: unknown }).score === "number" ? (v as { score: number }).score : null;
    const year = v && typeof v === "object" ? (v as { year?: number }).year : undefined;
    const src = sourceFor(key);
    if (score !== null && score > 0 && score <= 100 && src) out.push({ name: year ? `${name} ${year}` : name, score, source: src, ...(independent(src) ? {} : { byMaker: true as const }) });
  }
  const aa = m.aa_intelligence;
  const aaSrc = sources.find((s) => (s.metric ?? "").startsWith("aa_"))?.url;
  if (aa && typeof aa.score === "number" && aaSrc) out.push({ name: `Artificial Analysis Intelligence Index (${aa.index})`, score: aa.score, source: aaSrc });
  return out.slice(0, 4);
}

function hardware(m: RModel, needGB: number): string | undefined {
  const t = tierOf(m);
  if (t === "datacentre") {
    const fit = Object.entries(m.datacentre_fit ?? {}).find(([k, v]) => /^8x /.test(k) && v === true)?.[0];
    return fit ? `${fit.replace(/(\d+)GB$/, "$1 GB")} or bigger for the full-precision build (about ${Math.round(needGB)} GB)` : `a multi-GPU server with about ${Math.round(needGB)} GB of GPU memory`;
  }
  return undefined;
}

/** Which engines can load a GGUF, from the research's engine notes, and what version it needs. */
function ggufEngines(m: RModel, b: RBuild): { engines?: ("ollama" | "llama.cpp")[]; needs?: string } {
  const min = b.min_engine ?? m.engines.min_engine;
  if ((b.files?.length ?? 1) > 1) return { engines: ["llama.cpp"], needs: `llama-server: the weights are split over ${b.files!.length} files, which Ollama does not pull${min ? `; ${min}` : ""}` };
  if (!min) return {};
  const ollama = /Ollama\s*(>=|v?\d)/i.test(min) && !/Ollama with/i.test(min);
  return { ...(ollama ? {} : { engines: ["llama.cpp"] }), needs: min };
}

/** The `hf.co/<repo>:<tag>` name Ollama and `llama-server -hf` resolve: the quant label at the end of the file name. */
function pullName(repo: string, file: string, quant: string): string {
  const stem = (file.split("/").pop() ?? file).replace(/\.gguf$/i, "").replace(/-\d{5}-of-\d{5}$/, "");
  const tag = new RegExp(`((?:UD-)?${quant.replace(/^UD-/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})$`, "i").exec(stem)?.[1] ?? quant;
  return `hf.co/${repo}:${tag}`;
}

/** Phone facts from the research: RAM need at 4K context, which phone RAM sizes it fits, speeds measured on phones. */
let phoneData: Map<string, RPhone> = new Map();
function phoneOf(m: RModel, ggufWeightBytes: number | null) {
  const p = phoneData.get(m.hf_repo.toLowerCase());
  if (!p) return null;
  // The research measured some phones with a smaller file (a LiteRT build); the node downloads the pinned GGUF (and an
  // image model's vision file), so the need is never below those plus a 4096-token context and the runtime (0.4 GB).
  const needGB = Math.max(p.ram_need_gb_4k, ggufWeightBytes !== null ? ggufWeightBytes / 1e9 + 0.4 : 0);
  return {
    needGiB: ceilGib(needGB),
    fitsGB: Object.entries(p.fits).filter(([, v]) => v).map(([k]) => Number(k)).sort((a, b) => a - b),
    speeds: (p.tok_s ?? []).filter((t) => t.decode_tok_s > 0 && t.source_url?.startsWith("https://") && !/baseline/i.test(t.quant ?? "")).map((t) => ({ device: t.device, runtime: t.runtime, tps: t.decode_tok_s, vendor: !!t.vendor, source: t.source_url })),
  };
}

/** The registry's quantization class, or the build's own label when the class enum has none for it (Q1_0, Q6_K). */
const quantOf = (man: ModelManifest, b: RBuild) => (man.quantization.class !== "unknown" ? man.quantization.class : b.quant.toLowerCase().replace(/^ud-/, "").slice(0, 12));

// ------------------------------------------------------------------ main

type Skip = { model: string; build: string; why: string };

async function main(): Promise<void> {
  const data = JSON.parse(readFileSync(research!, "utf8")) as { models: RModel[]; phone?: { models: RPhone[] } };
  phoneData = new Map((data.phone?.models ?? []).map((p) => [p.hf_repo.toLowerCase(), p]));
  const clash = ADDED.filter((a) => data.models.some((m) => m.id === a.id));
  if (clash.length) throw new Error(`the re-check adds models the research file already has: ${clash.map((a) => a.id).join(", ")}`);
  data.models.push(...(ADDED as unknown as RModel[]));
  const extras = applyRecheck(data.models);
  // --permissive-only: Apache-2.0, MIT, OpenMDW and NVIDIA's open licence only, nothing with a revenue cap.
  const permissive = (m: RModel) => ["apache-2.0", "mit"].includes(m.licence.id) || /^(openmdw|nvidia-nemotron-open)/.test(m.licence.name ?? "");
  const hand = new Set(["qwen/qwen3-8b", "qwen/qwen3-4b", "openai/gpt-oss-20b", "google/gemma-4-26b-a4b-it"]);
  const only = arg("only")?.split(",");
  const candidates = data.models.filter((m) => (m.status === "listed" || m.status === "legacy") && !m.licence.gated && m.licence_review?.verdict !== "exclude" && !hand.has(m.id) && (!only || only.includes(m.id)) && (!process.argv.includes("--permissive-only") || permissive(m)));
  const installer: unknown[] = [];
  const gateway: unknown[] = [];
  const skipped: Skip[] = [];
  const warnings: Skip[] = [];
  let n = 0;
  for (const m of candidates) {
    n++;
    process.stderr.write(`[${n}/${candidates.length}] ${m.id}\n`);
    const check = async (kind: string, b: RBuild | null | undefined, ok: boolean, file?: string): Promise<ModelManifest | null> => {
      if (!b) return null;
      if (!ok) {
        skipped.push({ model: m.id, build: kind, why: "no stock engine loads this format for this architecture" });
        return null;
      }
      try {
        const man = await manifest(b.repo, b.commit, file);
        if (man.commit !== b.commit) throw new Error(`the Hub resolved ${b.commit} to ${man.commit}`);
        if (b.bytes !== null && b.bytes !== undefined && Math.abs(man.totals.weightBytes - b.bytes) > 1024) {
          // A safetensors repo can also carry an `original/` copy the research counted; the manifest pins only what the
          // engine loads, so that is noted. A GGUF or MLX file of another size is a different build: left out.
          if (kind === "vllm" && man.totals.weightBytes < b.bytes) warnings.push({ model: m.id, build: kind, why: `manifest pins ${man.totals.weightBytes} weight bytes; the research counted ${b.bytes} (the repo's other copies)` });
          else throw new Error(`weights are ${man.totals.weightBytes} bytes, research says ${b.bytes}`);
        }
        if (man.gated) throw new Error("the build repo is gated");
        return man;
      } catch (e) {
        skipped.push({ model: m.id, build: `${kind} ${b.repo}@${b.commit.slice(0, 8)}${file ? ` ${file}` : ""}`, why: e instanceof HubError ? `Hub: ${e.message}` : (e as Error).message });
        return null;
      }
    };
    const r = m.recommended ?? {};
    const vllm = await check("vllm", r.vllm, m.engines.vllm || m.engines.sglang);
    const gguf = await check("gguf", r.gguf, m.engines.llama_cpp, r.gguf?.files?.[0]);
    const mlx = await check("mlx", r.mlx, m.engines.mlx);
    if (!vllm && !gguf && !mlx) {
      skipped.push({ model: m.id, build: "model", why: "no build passed" });
      continue;
    }
    const kv = m.kv_cache?.gb_at_8k ?? 0;
    const vision = gguf && r.gguf && m.modalities?.includes("image") ? await visionFile(r.gguf.repo, gguf.commit) : null;
    const needGB = (man: ModelManifest) => man.totals.weightBytes / 1e9 + (man === gguf && vision ? vision.bytes / 1e9 : 0) + kv + 1.5;
    const x = extras.get(m.id);
    const paramsB = m.params_total_b ?? PARAMS_FROM_NAME(m);
    if (!Number.isFinite(paramsB)) {
      skipped.push({ model: m.id, build: "model", why: "no parameter count" });
      continue;
    }
    const active = m.moe && m.params_active_b && m.params_active_b < paramsB ? m.params_active_b : undefined;
    const best = [...new Set((m.roles ?? []).map((x) => BEST[x]).filter(Boolean))];
    const bench = benchmarks(m);
    const biggest = Math.max(...[vllm, gguf, mlx].filter((x): x is ModelManifest => !!x).map(needGB));
    const hw = x?.hardware ?? hardware(m, vllm ? needGB(vllm) : biggest);
    const ge = r.gguf && gguf ? ggufEngines(m, r.gguf) : {};
    const ggufFile = r.gguf?.files?.[0];
    const phone = phoneOf(m, gguf ? gguf.totals.weightBytes + (vision?.bytes ?? 0) : null);
    installer.push({
      id: m.id,
      label: m.name,
      launch: false,
      tier: tierOf(m),
      paramsB,
      ...(active ? { activeParamsB: active } : {}),
      contextLength: m.context_length,
      licence: x?.licence?.id ?? licenceOf(m),
      tools: m.supports.tools,
      reasoning: m.supports.reasoning,
      ...(hw ? { hardware: hw } : {}),
      ...(best.length ? { bestFor: best } : {}),
      ...(bench.length ? { benchmarks: bench } : {}),
      ...(licenceNote(m, x) ? { licenceNote: licenceNote(m, x) } : {}),
      ...(x?.caution ? { caution: x.caution } : {}),
      ...(phone ? { phone } : {}),
      // The research's picks for "better for this machine", kept only where the corrected roles still back them (the
      // independent re-check took some roles away, and a pick must not say more than the roles do).
      ...(picksOf(m).length ? { picks: picksOf(m) } : {}),
      ...(m.status === "legacy" ? { legacy: true } : {}),
      ollama: gguf && r.gguf && ggufFile ? { pull: pullName(r.gguf.repo, ggufFile, r.gguf.quant), manifestRoot: gguf.manifestRoot, quantization: quantOf(gguf, r.gguf), downloadGiB: gib(gguf.totals.weightBytes / 1e9), needGiB: ceilGib(needGB(gguf)), ...ge } : null,
      vllm: vllm && r.vllm ? { repo: r.vllm.repo, revision: vllm.commit, manifestRoot: vllm.manifestRoot, quantization: quantOf(vllm, r.vllm), weightsGiB: gib(vllm.totals.weightBytes / 1e9), needGiB: ceilGib(needGB(vllm)), toolParser: toolParser(m) } : null,
      ...(mlx && r.mlx ? { mlx: { repo: r.mlx.repo, revision: mlx.commit, manifestRoot: mlx.manifestRoot, quantization: quantOf(mlx, r.mlx), downloadGiB: gib(mlx.totals.weightBytes / 1e9), needGiB: ceilGib(needGB(mlx)), ...(x?.mlxNeeds ? { needs: x.mlxNeeds } : {}) } } : {}),
    });
    const base = vllm?.manifestRoot;
    const shape = active ? `${paramsB}B mixture-of-experts model with ${active}B active` : `${paramsB}B dense model`;
    const can = [m.supports.tools ? "tool calls" : null, m.supports.reasoning ? "a thinking mode" : null, m.modalities?.includes("image") ? "image input" : null].filter(Boolean);
    gateway.push({
      id: m.id,
      name: m.name,
      author: m.author.toLowerCase(),
      description: `${m.name}: ${shape}${can.length ? `, with ${can.length > 1 ? `${can.slice(0, -1).join(", ")} and ${can.at(-1)}` : can[0]}` : ""}. ${LICENCE_LABEL[x?.licence?.id ?? m.licence.id] ?? licenceOf(m)}.`,
      licence: x?.licence?.id ?? licenceOf(m),
      hfRepo: m.hf_repo,
      family: (m.model_type ?? m.author).replace(/_text$/, "").split(" ")[0]!,
      paramsB,
      contextLength: m.context_length,
      maxOutput: Math.min(32768, Math.max(4096, Math.floor(m.context_length / 4))),
      supports: { tools: m.supports.tools, json: true, reasoning: m.supports.reasoning },
      defaultMaxTokens: m.supports.reasoning ? 8192 : 4096,
      manifests: [
        ...(vllm && r.vllm ? [{ root: vllm.manifestRoot, repo: vllm.repo, commit: vllm.commit, quantization: quantOf(vllm, r.vllm) }] : []),
        ...(gguf && r.gguf && ggufFile ? [{ root: gguf.manifestRoot, repo: gguf.repo, commit: gguf.commit, file: ggufFile, quantization: quantOf(gguf, r.gguf), ...(base ? { base } : {}) }] : []),
        ...(mlx && r.mlx ? [{ root: mlx.manifestRoot, repo: mlx.repo, commit: mlx.commit, quantization: quantOf(mlx, r.mlx), ...(base ? { base } : {}) }] : []),
      ],
    });
  }
  const header = (what: string, type: string, from: string) =>
    `/**\n * ${what}. Generated by node/scripts/import-catalogue.ts: every build was rebuilt from its pinned\n * Hugging Face commit and its manifest root computed by the registry. Do not edit by hand; rerun the script.\n */\nimport type { ${type} } from "${from}";\n\n`;
  const root = new URL("../..", import.meta.url).pathname;
  writeFileSync(join(root, "node/install/src/catalog-imported.ts"), `${header("Models from the researched catalogue, for the installer", "CatalogModel", "./models")}export const IMPORTED: CatalogModel[] = ${JSON.stringify(installer, null, 2)};\n`);
  writeFileSync(join(root, "api/src/catalog/imported.ts"), `${header("Models from the researched catalogue, for the gateway", "CatalogModel", "./models")}export const IMPORTED: CatalogModel[] = ${JSON.stringify(gateway, null, 2)};\n`);
  const report = { at: new Date().toISOString(), candidates: candidates.length, imported: installer.length, skipped, warnings };
  if (arg("report")) writeFileSync(arg("report")!, JSON.stringify(report, null, 2));
  process.stderr.write(`imported ${installer.length} of ${candidates.length}; ${skipped.length} builds left out\n`);
}

main().catch((e) => {
  process.stderr.write(`${(e as Error).stack ?? e}\n`);
  process.exit(1);
});
