/**
 * The models the installer offers, and how to pick one for a machine.
 *
 * Every build here is one of the manifests the gateway accepts (api/src/catalog/models.ts; a test keeps the two in
 * step). Quickstart pulls exactly that build, so `cusp-node init` matches it to its pinned manifest and the receipts
 * name the weights that are really loaded:
 *   - Ollama pulls the pinned GGUF from Hugging Face as `hf.co/<repo>:<quant>`;
 *   - vLLM serves the pinned repo at the pinned commit.
 * A model that is not in the catalogue would be unlisted and get canaries only, so the installer never offers one.
 *
 * `needGiB` is the weights plus room for the KV cache at the advertised context and for the OS. It is a rule of thumb,
 * and `cusp-node quickstart --model` overrides it. Download sizes are the GGUF file sizes on Hugging Face.
 */
import type { Accelerator, Hardware } from "./hardware";
import { IMPORTED } from "./catalog-imported";

/** Engines that load a pinned build. GGUF runs in Ollama and llama.cpp; safetensors in vLLM and SGLang; MLX on Apple. */
export type Engine = "ollama" | "llama.cpp" | "vllm" | "sglang" | "mlx";
export const ENGINES: Engine[] = ["ollama", "llama.cpp", "vllm", "sglang", "mlx"];

export interface OllamaBuild {
  /** `ollama pull` name: the pinned GGUF on Hugging Face (`hf.co/<repo>:<quant>`). llama.cpp loads the same file. */
  pull: string;
  /** Manifest the pull matches (api/src/catalog/models.ts). */
  manifestRoot: string;
  /** Free text from the GGUF label class: int4, int8, bf16, mxfp4, or a low-bit class such as 1bit / 2bit. */
  quantization: string;
  downloadGiB: number;
  needGiB: number;
  /** Engines that can load this GGUF, when not both Ollama and llama.cpp (a new low-bit format may need llama.cpp). */
  engines?: ("ollama" | "llama.cpp")[];
  /** A version or build the file needs, in plain words: "llama.cpp b8500 or newer (Q1_0 kernels)". */
  needs?: string;
}

export interface VllmBuild {
  repo: string;
  revision: string;
  manifestRoot: string;
  quantization: string;
  /** The safetensors weights at the pinned commit. */
  weightsGiB: number;
  /** VRAM for the weights plus a working KV cache. */
  needGiB: number;
  /** `--tool-call-parser` for vLLM, or null when tool calls are not offered on this build. */
  toolParser: string | null;
  needs?: string;
}

/** An MLX build for Apple silicon (`mlx_lm.server`, LM Studio): a pinned safetensors repo in MLX format. */
export interface MlxBuild {
  repo: string;
  revision: string;
  manifestRoot: string;
  quantization: string;
  downloadGiB: number;
  needGiB: number;
  needs?: string;
}

/** What a model is best at, shown as a badge next to it. */
export type BestFor = "general" | "coding" | "reasoning" | "agents" | "tiny" | "vision" | "translation";

/** One published benchmark score, with where it was published. */
export interface Benchmark {
  /** Benchmark name as published: "MMLU-Pro", "GPQA Diamond", "SWE-bench Verified", "LiveCodeBench". */
  name: string;
  /** The score as published, in percent. */
  score: number;
  /** URL of the model card or report that publishes it. */
  source: string;
  /** Published by the model's maker, not measured independently. */
  byMaker?: boolean;
}

/**
 * Size classes, by the memory a model needs (weights plus an 8K context), which is what a provider has to own:
 *   phone        made to run on a phone: 1-bit and small quantized models in 1 to 4 GB
 *   small        fits in 8 GB: a base laptop or a small GPU
 *   desktop      16 to 32 GB: a Mac or one GPU
 *   workstation  64 to 128 GB: a big Mac Studio or a multi-GPU box
 *   datacentre   more: multi-GPU servers (8x H100 class and up)
 */
export type Tier = "phone" | "small" | "desktop" | "workstation" | "datacentre";
export const TIERS: Tier[] = ["phone", "small", "desktop", "workstation", "datacentre"];
export const TIER_LABEL: Record<Tier, string> = {
  phone: "Phone: Android phones with 6 to 16 GB, in Termux",
  small: "Small: fits in 8 GB, a base laptop or a small GPU",
  desktop: "Mac or one GPU: 16 to 32 GB",
  workstation: "Workstation: 64 to 128 GB, a big Mac or several GPUs",
  datacentre: "Data centre: multi-GPU servers",
};

export interface CatalogModel {
  /** CUSP model id, `author/slug`. */
  id: string;
  label: string;
  /** Served on day one by the CUSP house nodes, so buyers already ask for it (docs/spec.md section 12). */
  launch: boolean;
  tier: Tier;
  /** Total parameters in billions; `activeParamsB` is set for mixture-of-experts models. */
  paramsB: number;
  activeParamsB?: number;
  /** Advertised context, as the gateway catalogue lists it. */
  contextLength: number;
  licence: string;
  /** Tool calls and a reasoning (thinking) mode, as the gateway catalogue lists them. */
  tools: boolean;
  reasoning: boolean;
  /** What it takes in plain words, when the size alone does not say (data-centre models). */
  hardware?: string;
  bestFor?: BestFor[];
  benchmarks?: Benchmark[];
  /** A warning that goes with the model, in a sentence that says what kind: "Beta: ...", "Untested: ...". */
  caution?: string;
  /** What the licence asks of someone serving the model for pay (a revenue cap, attribution), with a link to it. */
  licenceNote?: { text: string; url: string };
  /** Set when the model also runs on a phone (any phone-tier model, and small ones measured on phones). */
  phone?: PhoneFacts;
  /** The models research's picks: its memory tier (8gb, 16gb, 32gb, 64gb, 128gb, datacentre) and the role. */
  picks?: { tier: string; role: string }[];
  /** An older model the research keeps listed but no longer picks: a newer one serves the same machines better. */
  legacy?: boolean;
  ollama: OllamaBuild | null;
  vllm: VllmBuild | null;
  mlx?: MlxBuild | null;
}

/** How a model does on a phone, from measured runs. */
export interface PhoneFacts {
  /** RAM it needs at a 4096-token context, the phone node's context. */
  needGiB: number;
  /** Phone RAM sizes (6, 8, 12, 16 GB) the research found it fits; the grade itself compares `needGiB` to the phone. */
  fitsGB: number[];
  /** Output tokens per second measured on phones, with where it was published; `vendor` when the maker measured it. */
  speeds: { device: string; runtime: string; tps: number; vendor: boolean; source: string }[];
}

/** Written by hand: the launch models, registered on chain first. */
const HAND: CatalogModel[] = [
  {
    id: "qwen/qwen3-8b",
    label: "Qwen3 8B",
    launch: true,
    // The research keeps it listed but picks newer models (Qwen3.5 9B on a 16 GB machine); buyers still ask for it.
    legacy: true,
    tier: "desktop",
    paramsB: 8,
    contextLength: 32768,
    licence: "apache-2.0",
    tools: true,
    reasoning: true,
    ollama: { pull: "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", manifestRoot: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", quantization: "int4", downloadGiB: 4.7, needGiB: 8 },
    vllm: { repo: "Qwen/Qwen3-8B", revision: "b968826d9c46dd6066d109eabc6255188de91218", manifestRoot: "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e", quantization: "bf16", weightsGiB: 15.3, needGiB: 22, toolParser: "hermes" },
  },
  {
    id: "qwen/qwen3-4b",
    label: "Qwen3 4B",
    launch: false,
    legacy: true,
    tier: "small",
    paramsB: 4,
    contextLength: 32768,
    licence: "apache-2.0",
    tools: true,
    reasoning: true,
    ollama: { pull: "hf.co/unsloth/Qwen3-4B-GGUF:BF16", manifestRoot: "2d4972f91e876cc47330bc22662415c8acb29fc955639f4201f84fc3f8c3e503", quantization: "bf16", downloadGiB: 7.5, needGiB: 11 },
    vllm: { repo: "Qwen/Qwen3-4B", revision: "1cfa9a7208912126459214e8b04321603b3df60c", manifestRoot: "7b8560a1e603745e261ff8570530afe903940bc3eef96c51961f179e385e2955", quantization: "bf16", weightsGiB: 7.5, needGiB: 12, toolParser: "hermes" },
  },
  {
    id: "openai/gpt-oss-20b",
    label: "gpt-oss 20B",
    launch: true,
    tier: "desktop",
    paramsB: 21,
    activeParamsB: 3.6,
    contextLength: 131072,
    licence: "apache-2.0",
    tools: true,
    reasoning: true,
    ollama: { pull: "hf.co/ggml-org/gpt-oss-20b-GGUF:MXFP4", manifestRoot: "8440b4a9771dbc1c0a101e1eb197a68a1fd76d049f35abd05c4067d11cec5425", quantization: "mxfp4", downloadGiB: 11.3, needGiB: 16 },
    vllm: { repo: "openai/gpt-oss-20b", revision: "6cee5e81ee83917806bbde320786a8fb61efebee", manifestRoot: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f", quantization: "mxfp4", weightsGiB: 12.8, needGiB: 20, toolParser: "openai" },
  },
  {
    id: "google/gemma-4-26b-a4b-it",
    label: "Gemma 4 26B A4B",
    launch: true,
    tier: "desktop",
    paramsB: 26,
    activeParamsB: 4,
    contextLength: 262144,
    licence: "apache-2.0",
    tools: true,
    reasoning: false,
    ollama: null,
    vllm: { repo: "google/gemma-4-26b-a4b-it", revision: "4d7ae4984b7db7de8f8457170b3f1a419ee76d52", manifestRoot: "49c12d75d429c62b6d4e072d4ad628f4b78444d39b61acb23969a6a8ec0da541", quantization: "bf16", weightsGiB: 48.1, needGiB: 60, toolParser: null },
  },
];

/** Every model providers can serve: the launch models, then the researched ones (catalog-imported, generated). */
export const CATALOG: CatalogModel[] = [...HAND, ...IMPORTED];

export type EngineChoice = "ollama" | "vllm";

export interface Recommendation {
  model: CatalogModel;
  engine: EngineChoice;
  /** One sentence for the operator: why this model and engine. */
  why: string;
}

const gib = (mib: number) => mib / 1024;

/** The Ollama build, when Ollama itself can load it (a new low-bit GGUF may need llama.cpp instead). */
export function ollamaBuild(m: CatalogModel): OllamaBuild | null {
  return m.ollama && (m.ollama.engines ?? ["ollama"]).includes("ollama") ? m.ollama : null;
}

function need(m: CatalogModel, engine: EngineChoice): number {
  const b = engine === "vllm" ? m.vllm : ollamaBuild(m);
  return b ? b.needGiB : Infinity;
}

/** Models with a build for this engine that fits this machine, smallest first. */
export function fitting(h: Hardware, engine: EngineChoice = "ollama"): CatalogModel[] {
  const mem = gib(h.modelMemoryMiB);
  if (h.phone) {
    // A phone is offered phone models only (fitOf says why the others are not), with a build its engine loads,
    // smallest phone need first.
    const phoneNeed = (m: CatalogModel) => m.phone?.needGiB ?? need(m, engine);
    return CATALOG.filter((m) => need(m, engine) < Infinity && fitOf(m, h).fit === "yes").sort((a, b) => phoneNeed(a) - phoneNeed(b));
  }
  return CATALOG.filter((m) => need(m, engine) <= mem).sort((a, b) => need(a, engine) - need(b, engine));
}

/** The smallest Ollama build in the catalogue, for "too small" messages. */
export function smallestOllamaNeed(): number {
  return Math.min(...CATALOG.map((m) => need(m, "ollama")));
}

/**
 * The largest launch model that fits, else the largest model that fits, else null (the machine is too small to
 * earn). NVIDIA on Linux gets vLLM when a launch model fits in VRAM under it, because only vLLM endpoints can reach
 * the re-executed tier (docs/spec.md section 6); everything else gets Ollama.
 */
export function recommend(h: Hardware): Recommendation | null {
  if (h.accelerator === "nvidia" && h.os === "linux") {
    const pick = [...fitting(h, "vllm")].reverse().find((m) => m.launch);
    if (pick) return { model: pick, engine: "vllm", why: `${pick.label} fits in ${Math.floor(gib(h.modelMemoryMiB))} GB of VRAM under vLLM, the engine that can reach the re-executed tier.` };
  }
  const o = fitting(h, "ollama");
  if (!o.length) return null;
  const pick = defaultPick(o)!;
  const where = h.phone ? "this phone's memory for a model" : h.accelerator === "cpu" ? "RAM (CPU only, so expect a low tokens-per-second score)" : h.accelerator === "apple" ? "usable unified memory" : "VRAM";
  const kind = pick.launch ? "launch model" : pick.bestFor?.includes("general") ? "all-round model" : "model";
  return { model: pick, engine: "ollama", why: `${pick.label} is the largest ${kind} that fits in ${Math.floor(gib(h.modelMemoryMiB))} GB of ${where}.` };
}

/**
 * The model to offer first from those that fit (smallest need first): the largest launch model, which buyers already
 * ask for; else the largest one the research marks best for general use; else the largest.
 */
export function defaultPick(fits: CatalogModel[]): CatalogModel | undefined {
  return [...fits].reverse().find((m) => m.launch) ?? [...fits].reverse().find((m) => m.bestFor?.includes("general")) ?? fits.at(-1);
}

/** The models research's memory tier for this machine, by the memory a model gets here. */
export function machineTier(h: MachineShape): string {
  if (h.phone) return "phone";
  const g = gib(h.modelMemoryMiB);
  return g < 10 ? "8gb" : g < 21 ? "16gb" : g < 42 ? "32gb" : g < 85 ? "64gb" : g < 500 ? "128gb" : "datacentre";
}

export interface CatalogPick {
  model: CatalogModel;
  /** The research's roles for it on this machine's tier, best general first: "Best general", "Best reasoning", ... */
  roles: string[];
}

const ROLE_ORDER = ["best general", "best reasoning", "best coding"];

/**
 * The catalogue's picks for this machine: the research's best general, reasoning and coding models for its memory tier
 * whose Ollama build fits here, best general first. Empty on a phone (recommend() picks there) and where none fits.
 */
export function catalogPicks(h: MachineShape): CatalogPick[] {
  if (h.phone) return [];
  const tier = machineTier(h);
  const out: CatalogPick[] = [];
  for (const m of CATALOG) {
    if (m.legacy || !ollamaBuild(m) || fitOf(m, h).builds.find((b) => b.build === "ollama")?.fit !== "yes") continue;
    const roles = (m.picks ?? []).filter((p) => p.tier === tier && ROLE_ORDER.includes(p.role.toLowerCase())).map((p) => p.role);
    if (roles.length) out.push({ model: m, roles: [...new Set(roles)].sort((x, y) => ROLE_ORDER.indexOf(x.toLowerCase()) - ROLE_ORDER.indexOf(y.toLowerCase())) });
  }
  return out.sort((a, b) => ROLE_ORDER.indexOf(a.roles[0]!.toLowerCase()) - ROLE_ORDER.indexOf(b.roles[0]!.toLowerCase()));
}

/** The Artificial Analysis Intelligence Index score, when the catalogue has one. */
export const aaScore = (m: CatalogModel): number | null => m.benchmarks?.find((b) => /^Artificial Analysis Intelligence Index/i.test(b.name))?.score ?? null;

/** Accepts a CUSP id, an Ollama pull name, a vLLM repo, or a short tag such as `qwen3-8b` / `qwen3:8b`. */
export function findModel(idOrTag: string): CatalogModel | undefined {
  const k = idOrTag.trim().toLowerCase();
  const short = k.replace(":", "-");
  return CATALOG.find(
    (m) =>
      m.id === k ||
      m.id.split("/")[1] === short ||
      m.ollama?.pull.toLowerCase() === k ||
      m.vllm?.repo.toLowerCase() === k,
  );
}

// ---------------------------------------------------------------- fit: can this machine serve it?

/**
 * yes: the build and a working KV cache fit in the memory this machine has for a model.
 * tight: the weights fit with at least `TIGHT_MARGIN_GIB` to spare, but not the full advertised context: it serves
 *        with a shorter context and leaves the machine little room.
 * no: the weights do not fit.
 */
export type Fit = "yes" | "tight" | "no";
export const TIGHT_MARGIN_GIB = 1;

/** The part of `Hardware` the fit needs, so the site's checker can describe a machine it cannot probe. */
export type MachineShape = Pick<Hardware, "accelerator" | "os" | "modelMemoryMiB"> & {
  /** A phone: only phone-tier models are offered. */
  phone?: { ramTierGB: number } | null;
  /** `apple-m5-24gb`, `rtx-4090-24gb`: sharpens the speed estimate when known. */
  gpuClass?: string;
};

export type BuildKind = "ollama" | "vllm" | "mlx";

export interface BuildFit {
  build: BuildKind;
  fit: Fit;
  weightsGiB: number;
  needGiB: number;
  quantization: string;
  engines: Engine[];
  needs?: string;
}

export interface ModelFit {
  model: CatalogModel;
  /** Why the model is not offered on this machine at all (a desktop-size model on a phone), when it is not. */
  refused?: string;
  /** The best of `builds`. */
  fit: Fit;
  best: BuildFit | null;
  /** The builds this kind of machine can run at all (vLLM needs a Linux GPU, MLX needs Apple silicon). */
  builds: BuildFit[];
  haveGiB: number;
}

const RANK: Record<Fit, number> = { yes: 0, tight: 1, no: 2 };

export function grade(needGiB: number, weightsGiB: number, haveGiB: number): Fit {
  if (needGiB <= haveGiB) return "yes";
  return weightsGiB + TIGHT_MARGIN_GIB <= haveGiB ? "tight" : "no";
}

/** Engines that load each build of a model, in display order. */
export function buildEngines(m: CatalogModel, build: BuildKind): Engine[] {
  if (build === "ollama") return m.ollama ? (m.ollama.engines ?? ["ollama", "llama.cpp"]) : [];
  if (build === "vllm") return m.vllm ? ["vllm", "sglang"] : [];
  return m.mlx ? ["mlx"] : [];
}

/** Every engine some pinned build of the model runs in. */
export function enginesOf(m: CatalogModel): Engine[] {
  const all = new Set<Engine>([...buildEngines(m, "ollama"), ...buildEngines(m, "vllm"), ...buildEngines(m, "mlx")]);
  return ENGINES.filter((e) => all.has(e));
}

/** The machines a build is for: GGUF anywhere, vLLM on a Linux GPU (WSL counts), MLX on Apple silicon. */
export function buildRunsOn(build: BuildKind, h: Pick<Hardware, "accelerator" | "os">): boolean {
  if (build === "vllm") return (h.accelerator === "nvidia" || h.accelerator === "amd") && h.os === "linux";
  if (build === "mlx") return h.accelerator === "apple";
  return true;
}

function builds(m: CatalogModel): { kind: BuildKind; weightsGiB: number; needGiB: number; quantization: string; needs?: string }[] {
  const out: { kind: BuildKind; weightsGiB: number; needGiB: number; quantization: string; needs?: string }[] = [];
  if (m.vllm) out.push({ kind: "vllm", weightsGiB: m.vllm.weightsGiB, needGiB: m.vllm.needGiB, quantization: m.vllm.quantization, needs: m.vllm.needs });
  if (m.ollama) out.push({ kind: "ollama", weightsGiB: m.ollama.downloadGiB, needGiB: m.ollama.needGiB, quantization: m.ollama.quantization, needs: m.ollama.needs });
  if (m.mlx) out.push({ kind: "mlx", weightsGiB: m.mlx.downloadGiB, needGiB: m.mlx.needGiB, quantization: m.mlx.quantization, needs: m.mlx.needs });
  return out;
}

/** The smallest memory any build of the model needs to fit fully, whatever the machine. */
export function minNeedGiB(m: CatalogModel): number {
  return Math.min(...builds(m).map((b) => b.needGiB));
}

/** The smallest download among the model's builds (GGUF or MLX); the safetensors weights when it has neither. */
export function smallestDownloadGiB(m: CatalogModel): number {
  return Math.min(...builds(m).map((b) => b.weightsGiB));
}

/**
 * How well a model fits a machine: each build the machine can run, graded, and the best one. On a tie the order is
 * vLLM (it reaches the re-executed tier), then GGUF, then MLX.
 */
/** A model a phone may serve: one made for phones, or a small one measured on phones. */
export const forPhones = (m: CatalogModel): boolean => m.tier === "phone" || !!m.phone;

export function fitOf(m: CatalogModel, h: MachineShape): ModelFit {
  const haveGiB = h.modelMemoryMiB / 1024;
  const graded: BuildFit[] = builds(m)
    .filter((b) => buildRunsOn(b.kind, h))
    .map((b) => ({ build: b.kind, fit: grade(b.needGiB, b.weightsGiB, haveGiB), weightsGiB: b.weightsGiB, needGiB: b.needGiB, quantization: b.quantization, engines: buildEngines(m, b.kind), ...(b.needs ? { needs: b.needs } : {}) }));
  const best = [...graded].sort((a, b) => RANK[a.fit] - RANK[b.fit])[0] ?? null;
  // A phone runs phone models only: a bigger one would load, if at all, and then overheat and drain it.
  if (h.phone && !forPhones(m)) return { model: m, fit: "no", best, builds: graded, haveGiB, refused: "made for computers, not phones" };
  if (h.phone && m.phone) {
    // Measured facts beat the formula: the RAM sizes it was found to fit, at the phone node's 4096-token context.
    const g = graded.find((b) => b.build === "ollama") ?? null;
    const fit: Fit = m.phone.needGiB <= haveGiB ? "yes" : m.phone.needGiB <= haveGiB + TIGHT_MARGIN_GIB ? "tight" : "no";
    const phoneBuild = g ? { ...g, fit, needGiB: m.phone.needGiB } : null;
    return { model: m, fit: phoneBuild ? fit : "no", best: phoneBuild, builds: phoneBuild ? [phoneBuild] : graded, haveGiB, ...(phoneBuild ? {} : { refused: "no GGUF build for a phone" }) };
  }
  return { model: m, fit: best?.fit ?? "no", best, builds: graded, haveGiB };
}

/**
 * Memory a phone can give a model: about 55% of its nominal RAM (6 GB gives 3.3, 8 gives 4.4, 12 gives 6.6, 16 gives
 * 8.8 GB). Android keeps the system and recent apps resident and kills a process that takes more.
 */
export function phoneBudgetMiB(ramTierGB: number): number {
  return Math.floor((ramTierGB * 0.55 * 1e9) / 1048576);
}

/**
 * The phone speed that best predicts a phone node: an Android run (the node runs in Termux), with llama.cpp, measured
 * independently before the maker's own figure; an iPhone run only when no Android one was published.
 */
export function phoneSpeed(m: CatalogModel): PhoneFacts["speeds"][number] | null {
  const s = m.phone?.speeds ?? [];
  const android = s.filter((x) => !/iphone|ipad/i.test(x.device));
  const pool = android.length ? android : s;
  // llama.cpp is what a phone node runs; a run on another runtime (LiteRT, MLX) only when there is none.
  const llama = (x: { runtime: string }) => Number(!/llama\.cpp/i.test(x.runtime));
  return [...pool].sort((a, b) => llama(a) - llama(b) || Number(a.vendor) - Number(b.vendor) || b.tps - a.tps)[0] ?? null;
}

/** A phone, described by its nominal RAM: what the installer would detect on it. */
export function phoneOf(ramGB: number): MachineShape {
  return { accelerator: "cpu", os: "linux", modelMemoryMiB: phoneBudgetMiB(ramGB), phone: { ramTierGB: ramGB } };
}

// ---------------------------------------------------------------- speed and earnings estimates

/**
 * Memory bandwidth in GB/s, which bounds how fast a model generates: every token reads the active weights once. A
 * coarse table by kind and memory, sharpened by the Apple chip when the gpuClass names it. An estimate, said as one.
 */
export function bandwidthGBps(h: MachineShape): number {
  const gbMem = h.modelMemoryMiB / 1024;
  if (h.phone) return h.phone.ramTierGB <= 6 ? 30 : h.phone.ramTierGB <= 8 ? 45 : h.phone.ramTierGB <= 12 ? 60 : 70;
  if (h.accelerator === "apple") {
    const chip = /apple-m(\d+)(?:-(pro|max|ultra))?/.exec(h.gpuClass ?? "");
    if (chip) {
      const gen = Number(chip[1]);
      const base = gen >= 5 ? 153 : gen === 4 ? 120 : gen >= 2 ? 100 : 68;
      return chip[2] === "ultra" ? base * 5.4 : chip[2] === "max" ? base * 3.6 : chip[2] === "pro" ? base * 1.8 : base;
    }
    return gbMem <= 18 ? 120 : gbMem <= 40 ? 273 : gbMem <= 100 ? 546 : 819;
  }
  if (h.accelerator === "nvidia" || h.accelerator === "amd") return gbMem <= 8 ? 300 : gbMem <= 12 ? 360 : gbMem <= 16 ? 450 : gbMem <= 24 ? 950 : gbMem <= 48 ? 900 : gbMem <= 80 ? 2000 : 2000 * Math.min(8, gbMem / 80);
  return 60;
}

/**
 * Expected output tokens per second for a build on a machine: half the memory bandwidth over the weights read per
 * token (the active share of a mixture-of-experts model). Null when the build does not fit.
 */
export function estimateTps(m: CatalogModel, f: BuildFit | null, h: MachineShape): number | null {
  if (!f || f.fit === "no") return null;
  const active = m.activeParamsB ? m.activeParamsB / m.paramsB : 1;
  const readGB = Math.max(0.1, f.weightsGiB * 1.0737 * active);
  const tps = (0.5 * bandwidthGBps(h)) / readGB;
  return Math.round(tps * (f.fit === "tight" ? 0.8 : 1));
}

/**
 * What one more node could earn a day from a model, in USDC, from real demand only: the output tokens buyers paid for
 * in the last 7 days, a day's worth of them shared equally with the nodes serving the model now, at the output price
 * per 1M tokens; never more than the node can generate at `tps`. Null when the model had no paid demand: nothing is
 * guessed.
 */
export function earningsPerDay(paidTokens7d: number, liveNodes: number, tps: number, priceOutPerM: number): number | null {
  if (!(paidTokens7d > 0) || !(tps > 0)) return null;
  const share = paidTokens7d / 7 / (Math.max(0, liveNodes) + 1);
  return (Math.min(share, tps * 86_400) * priceOutPerM) / 1e6;
}

export interface CatalogFilter {
  fits?: Fit[];
  tier?: Tier;
  engine?: Engine;
  /** Matched against the id, label, licence and best-for badges, case ignored. */
  search?: string;
}

/** The catalogue graded for a machine and filtered, in tier order and, within a tier, smallest first. */
export function catalogFor(h: MachineShape, f: CatalogFilter = {}, catalog: CatalogModel[] = CATALOG): ModelFit[] {
  const needle = f.search?.trim().toLowerCase();
  return catalog
    .filter((m) => !f.tier || m.tier === f.tier)
    .filter((m) => !f.engine || enginesOf(m).includes(f.engine))
    .filter((m) => !needle || `${m.id} ${m.label} ${m.licence} ${(m.bestFor ?? []).join(" ")}`.toLowerCase().includes(needle))
    .map((m) => fitOf(m, h))
    .filter((x) => !f.fits || f.fits.includes(x.fit))
    .sort((a, b) => TIERS.indexOf(a.model.tier) - TIERS.indexOf(b.model.tier) || minNeedGiB(a.model) - minNeedGiB(b.model) || a.model.id.localeCompare(b.model.id));
}

/** `41B` or `975B (41B active)`. */
export function paramsLabel(m: Pick<CatalogModel, "paramsB" | "activeParamsB">): string {
  const n = (x: number) => `${x < 10 && !Number.isInteger(x) ? x.toFixed(1) : Math.round(x)}B`;
  return m.activeParamsB ? `${n(m.paramsB)} (${n(m.activeParamsB)} active)` : n(m.paramsB);
}

/** `32K`, `128K`, `1M`. */
export function contextLabel(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 1_048_576)}M` : `${Math.round(tokens / 1024)}K`;
}

/** Default price per 1M tokens for a new offer, by tier, in USDC: a starting point the provider changes. */
export const DEFAULT_PRICE: Record<Tier, { in: string; out: string }> = {
  phone: { in: "0.01", out: "0.04" },
  small: { in: "0.02", out: "0.08" },
  desktop: { in: "0.05", out: "0.20" },
  workstation: { in: "0.15", out: "0.60" },
  datacentre: { in: "0.40", out: "1.60" },
};

/** Default offer price for a model id, by its tier; the desktop price for a model outside the catalogue. */
export function defaultPrice(id: string | null | undefined): { in: string; out: string } {
  const m = id ? findModel(id) : undefined;
  return DEFAULT_PRICE[m?.tier ?? "desktop"];
}

/**
 * A machine described by what its owner knows: the accelerator and its memory in GB (VRAM summed over GPUs; total
 * unified memory on a Mac; RAM without a GPU). Memory for a model follows detectHardware: all of the VRAM, about two
 * thirds to three quarters of unified memory, 60% of RAM.
 */
export function machineOf(accelerator: Accelerator, memGB: number): MachineShape {
  const mib = Math.round(memGB * 1024);
  const modelMemoryMiB = accelerator === "apple" ? Math.floor(mib * (mib > 36 * 1024 ? 0.75 : 0.66)) : accelerator === "cpu" ? Math.floor(mib * 0.6) : mib;
  return { accelerator, os: accelerator === "apple" ? "macos" : "linux", modelMemoryMiB };
}
