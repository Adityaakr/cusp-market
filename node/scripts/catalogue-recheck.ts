/**
 * Corrections from the independent re-check of the researched catalogue (2026-12-27), applied by import-catalogue.ts
 * before it builds anything. The research file stays as it was written; every change to it is here, with the
 * re-check's reason. Duplicate weight copies (its section 3) are fixed where they are pinned, in the registry's
 * manifest builder, and vision files (section 4) are sized from each GGUF repo's own file list by the importer.
 */

/** The parts of a researched model this file changes; the importer's own type has the rest. */
export interface Correctable {
  id: string;
  name: string;
  hf_repo: string;
  context_length: number;
  modalities?: string[];
  roles?: string[];
  engines: { mlx: boolean; min_engine?: string };
  kv_cache?: { gb_at_8k?: number };
  licence: { id: string; link?: string | null };
  benchmarks?: Record<string, unknown> & { sources?: { metric?: string; url?: string; note?: string }[] };
  recommended: { gguf?: { quant: string; files?: string[]; min_engine?: string } | null; mlx?: unknown };
}

/** What the re-check changed for one model, beyond the research file's own fields. */
export interface Extra {
  /** A warning shown with the model: "Beta: ..." or "Untested: ...". */
  caution?: string;
  /** Hardware in plain words, where the research's own claim was wrong. */
  hardware?: string;
  /** What the MLX build needs, when stock mlx-lm cannot load it. */
  mlxNeeds?: string;
  /** Replaces the licence label and link (Ornith: its MIT licence file does not exist). */
  licence?: { id: string; url: string; note: string };
}

/** Best-for roles after the re-check's picks (section 1). Nanbeige 4.3 3B waits for our own test: the old picks stay. */
const ROLES: Record<string, string[]> = {
  "qwen/qwen3.5-4b": ["general", "reasoning", "coding", "multimodal", "tiny"], // also 8 GB multimodal and 16 GB tiny
  "qwen/qwen3.5-2b": [], // 8 GB tiny goes to MiniCPM5-2B
  "google/gemma-4-e4b-it": ["multimodal"], // 16 GB tiny goes to Qwen3.5 4B; kept for audio
  "ornith-ai/ornith-1.5-9b": [], // to beta
  "ornith-ai/ornith-1.5-122b": [], // to beta
  "meta-models/muse-glimmer-1.5-30b": ["general", "coding", "reasoning", "multimodal"], // 32, 64 and 128 GB
  "qwen/qwen3.8-27b": ["general", "reasoning", "multimodal"], // 32 and 128 GB multimodal; reasoning runner-up
  "qwen/qwen3.5-122b-a10b": [], // beaten by smaller models at 128 GB
  "openai/gpt-oss-120b": [], // 128 GB reasoning to Muse, tiny to Qwen4 35B A3B
  "thinkingmachines/inkling-small": [], // the 128 GB stretch pick is dropped
  "zai-org/glm-5.3-flash": ["general", "multimodal"], // data-centre multimodal
};

/** Section 7: mlx-lm v0.32.2 cannot load these MLX builds; mlx-vlm can. */
const MLX_VLM = ["google/gemma-4-12b-it", "qwen/qwen4-35b-a3b", "thinkingmachines/inkling-2-mini", "thinkingmachines/inkling-small", "thinkingmachines/inkling-2-small", "zai-org/glm-5.3-flash", "deepseek-ai/deepseek-v4-pro"];

const EXTRA: Record<string, Extra> = {
  "openbmb/minicpm5-15b-a2.5b": { caution: "Beta: independent tests score it low on agent work (Terminal-Bench 4.1 0%), and its speed figures are its maker's." },
  "ornith-ai/ornith-1.5-9b": { caution: "Beta: an anonymous maker, and every score is its own. It quotes its base model at SWE-bench Verified 53.2, where Xiaomi measures 60.0, so its claimed gain is probably overstated." },
  "ornith-ai/ornith-1.5-122b": { caution: "Beta: an anonymous maker, and no independent score." },
  "nanbeige/nanbeige4.3-3b": { caution: "Untested: its maker's scores are strong and independent tests point the same way, but none compares it directly with the models here yet. It may be slow (5.5 tok/s on an iPhone 17 Pro)." },
  "zai-org/glm-5.3-flash": { hardware: "8x H100 80 GB or 4x H200 141 GB for the full-precision build (about 330 GB)" },
};
for (const id of MLX_VLM) EXTRA[id] = { ...EXTRA[id], mlxNeeds: "mlx-vlm 0.8.6 or later (mlx-lm cannot load it)" };

/** Ornith's cards say MIT, but no licence file exists (HTTP 404); each derives from an Apache-2.0 Qwen3.5 model. */
const ORNITH_BASE: Record<string, string> = {
  "ornith-ai/ornith-1.5-9b": "Qwen/Qwen3.5-9B",
  "ornith-ai/ornith-1.5-35b-a3b": "Qwen/Qwen3.5-35B-A3B",
  "ornith-ai/ornith-1.5-122b": "Qwen/Qwen3.5-122B-A10B",
  "ornith-ai/ornith-1.5-397b": "Qwen/Qwen3.5-397B-A17B",
};

/** Section 8: modalities the research missed. */
const MODALITIES_ADD: Record<string, string[]> = {
  ...Object.fromEntries(
    ["deepseek-ai/deepseek-v4.1-flash-1214", "zai-org/glm-5.4", "zai-org/glm-5.3-flash", "minimaxai/minimax-m3", "minimaxai/minimax-m3.1-flash", "tencent/hy4.1-flash", "moonshotai/kimi-k2.6", "moonshotai/kimi-k2.7-code", "mistralai/devstral-small-2-24b-instruct-2512", "mistralai/magistral-small-2509", "mistralai/mistral-large-4-1t-a52b", "xiaomimimo/mimo-v2.6-distill-qwen-9b"].map((id) => [id, ["image"]]),
  ),
  "xiaomimimo/mimo-v2.6-pro-rl": ["image", "audio"],
  "xiaomimimo/mimo-v2.6-flash-rl": ["image", "audio"],
  "google/gemma-4-12b-it": ["audio"],
  "nvidia/nvidia-nemotron-3.5-bolt-e2b-bf16": ["audio"],
  "nvidia/nvidia-nemotron-3.5-bolt-e4b-bf16": ["audio"],
};

/** Section 8: the Hy-MT3 cards set an 8K context, not 256K. */
const CONTEXT: Record<string, number> = { "tencent/hy-mt3-1.8b": 8192, "tencent/hy-mt3-7b": 8192, "tencent/hy-mt3-30b-a3b": 8192 };

/** Section 4: KV cache at 8K the research left out, and Nemotron 3 Nano 4B, which has 4 attention layers of 42. */
const KV_8K: Record<string, number> = {
  "nvidia/nvidia-nemotron-3.5-bolt-74b-a9b-bf16": 0.07,
  "nvidia/nvidia-nemotron-3.5-super-vl-120b-a12b-bf16": 0.07,
  "nvidia/nvidia-nemotron-3-ultra-550b-a55b-bf16": 0.1,
  "nvidia/nvidia-nemotron-3-nano-4b-bf16": 0.16, // need 4.5 GB with the Q4_K_M file, not 5.7
};

/** Section 5: Artificial Analysis' own GPQA Diamond, where it exists, in place of the maker's. */
const AA_GPQA: Record<string, [score: number, url: string]> = {
  "qwen/qwen3.5-4b": [77.1, "https://artificialanalysis.ai/models/qwen3-5-4b"],
  "qwen/qwen3.5-9b": [80.6, "https://artificialanalysis.ai/models/qwen3-5-9b"],
  "google/gemma-4-12b-it": [75.3, "https://artificialanalysis.ai/models/gemma-4-12b"],
  "google/gemma-4-e4b-it": [57.6, "https://artificialanalysis.ai/models/gemma-4-e4b"],
  "google/gemma-4-e2b-it": [43.3, "https://artificialanalysis.ai/models/gemma-4-e2b"],
};
/** Section 5: GLM-5.3 Flash's GPQA 91.2 and HLE 39.9 are Artificial Analysis measurements, not the maker's. */
const AA_SOURCE: Record<string, [metrics: string, url: string]> = {
  "zai-org/glm-5.3-flash": ["gpqa_diamond, hle", "https://artificialanalysis.ai/models/glm-5-3-flash"],
};

/** Section 7: Aion 1.0's architecture is in llama.cpp b13665 and Ollama 0.40.26, not in llama.cpp v1.2.0. */
const MIN_ENGINE: Record<string, string> = { "microsoft/aion-1.0-instruct-2.3b": "llama.cpp >= b13665 / Ollama >= 0.40.26" };

/** Section 7: llama.cpp cannot load Inkling Small, so its GGUF is not offered. */
const NO_GGUF = new Set(["thinkingmachines/inkling-small"]);

/** Section 8: unsloth files labelled Q4_K_M that are its UD-Q4_K_M (the pinned file names already say so). */
const UD_QUANT = new Set(["thinkingmachines/inkling-2-mini", "qwen/qwen3.8-27b", "mistralai/mistral-small-4-119b-2603", "nvidia/nvidia-nemotron-3.5-lightning-30b-a3b-bf16", "nvidia/nvidia-nemotron-3-super-120b-a12b-bf16"]);

/** Section 2: an MLX build for Muse Glimmer 1.5, which had none. */
const ADD_MLX: Record<string, { engine: string; quant: string; repo: string; commit: string; bytes: number }> = {
  "meta-models/muse-glimmer-1.5-30b": { engine: "mlx", quant: "4bit", repo: "lmstudio-community/Muse-Glimmer-1.5-30B-MLX-4bit", commit: "1b47fc5b30bc9a64650fb3ac3ee30451957fdca4", bytes: 17_376_243_624 },
};

const kv8k = (layers: number, kvHeads: number, headDim: number) => Math.round((2 * layers * kvHeads * headDim * 2 * 8192) / 1e7) / 100;

/**
 * Section 2: models the re-check adds. Commits, files and sizes as it gives them (short commits resolved on the Hub);
 * layer shapes from each pinned config.json; all three are Apache-2.0.
 */
export const ADDED = [
  {
    id: "openbmb/minicpm5-2b",
    name: "MiniCPM5 2B",
    author: "OpenBMB",
    hf_repo: "openbmb/MiniCPM5-2B",
    licence: { id: "apache-2.0", name: null, link: null, gated: false, restrictions: null },
    model_type: "minicpm",
    params_total_b: 2.5,
    params_active_b: 2.5,
    moe: false,
    context_length: 131072,
    modalities: ["text"],
    supports: { tools: true, reasoning: true },
    engines: { vllm: true, sglang: false, llama_cpp: true, mlx: true },
    kv_cache: { gb_at_8k: kv8k(42, 2, 128) },
    recommended: {
      gguf: { engine: "llama.cpp/ollama", quant: "Q4_K_M", repo: "openbmb/MiniCPM5-2B-GGUF", commit: "8ad02b786ab81e33d465e1c80562640c55ab2877", files: ["MiniCPM5-2B-Q4_K_M.gguf"], bytes: 1_561_318_368 },
      mlx: { engine: "mlx", quant: "4bit", repo: "openbmb/MiniCPM5-2B-MLX", commit: "c8c072dbfbc5ce9c8faf3fbff9665b86fdc29c62", bytes: 1_416_035_216 },
      vllm: { engine: "vllm", quant: "bf16", repo: "openbmb/MiniCPM5-2B", commit: "d51d4c66ed6602a87bb6db31e61f0517e04cac22", bytes: null },
    },
    tier: "8gb",
    roles: ["general", "tiny"], // 6 GB phone general (text) and 8 GB tiny
    benchmarks: { gpqa_diamond: 70.2, hle: 8.9, sources: [{ metric: "gpqa_diamond, hle", url: "https://artificialanalysis.ai/models/minicpm5-2b" }] },
    aa_intelligence: null,
    status: "listed",
    licence_review: null,
  },
  {
    id: "ifm/k2-horizon-7b",
    name: "K2-Horizon 7B",
    author: "IFM",
    hf_repo: "IFM/K2-Horizon-7B",
    licence: { id: "apache-2.0", name: null, link: "https://huggingface.co/IFM/K2-Horizon-7B/blob/5f69be4e0de6f98024536b997f19ec19b547d852/LICENSE", gated: false, restrictions: null },
    model_type: "k2_horizon",
    params_total_b: 9,
    params_active_b: 9,
    moe: false,
    context_length: 524288,
    modalities: ["text"],
    supports: { tools: true, reasoning: true },
    engines: { vllm: true, sglang: true, llama_cpp: true, mlx: false, min_engine: "llama.cpp >= b13665" },
    kv_cache: { gb_at_8k: kv8k(36, 8, 128) },
    recommended: {
      gguf: { engine: "llama.cpp", quant: "Q4_K_M", repo: "IFM/K2-Horizon-7B-GGUF", commit: "e8af51bf1a8cd34d52cd3c824301cfcb8565324b", files: ["K2-Horizon-7B-Q4_K_M.gguf"], bytes: 5_592_217_984 },
      mlx: null,
      vllm: { engine: "vllm", quant: "bf16", repo: "IFM/K2-Horizon-7B", commit: "5f69be4e0de6f98024536b997f19ec19b547d852", bytes: null },
    },
    tier: "16gb",
    roles: ["coding"], // 16 GB coding runner-up, while Nanbeige 4.3 3B waits for our test
    benchmarks: { gpqa_diamond: 75.6, livecodebench: 72.7, aime: { score: 90.2, year: 2026 }, hle: 19.5, sources: [{ metric: "benchmarks", url: "https://huggingface.co/IFM/K2-Horizon-7B" }] },
    aa_intelligence: null,
    status: "listed",
    licence_review: null,
  },
  {
    id: "nanbeige/nanbeige4.3-33b",
    name: "Nanbeige 4.3 33B",
    author: "Nanbeige",
    hf_repo: "Nanbeige/Nanbeige4.3-33B",
    licence: { id: "apache-2.0", name: null, link: null, gated: false, restrictions: null },
    model_type: "nanbeige",
    params_total_b: 33.1,
    params_active_b: 33.1,
    moe: false,
    context_length: 524288,
    modalities: ["text"],
    supports: { tools: true, reasoning: true },
    engines: { vllm: true, sglang: false, llama_cpp: true, mlx: false },
    kv_cache: { gb_at_8k: kv8k(52, 8, 128) },
    recommended: {
      gguf: { engine: "llama.cpp/ollama", quant: "Q4_K_M", repo: "bartowski/Nanbeige_Nanbeige4.3-33B-GGUF", commit: "9beb68421fdf7be095093a6888325fa2c83ddd38", files: ["Nanbeige_Nanbeige4.3-33B-Q4_K_M.gguf"], bytes: 20_788_825_216 },
      mlx: null,
      vllm: { engine: "vllm", quant: "bf16", repo: "Nanbeige/Nanbeige4.3-33B", commit: "df919e1e2cf077a22204c78b6c826bf3db18bc08", bytes: null },
    },
    tier: "32gb",
    roles: ["coding"], // 32 GB coding runner-up (Terminal-Bench 4.1 29.3)
    benchmarks: {},
    aa_intelligence: null,
    status: "listed",
    licence_review: null,
  },
];

/** Applies the corrections in place, and returns what the importer adds to each model's entry. */
export function applyRecheck<M extends Correctable>(models: M[]): Map<string, Extra> {
  const extra = new Map<string, Extra>(Object.entries(EXTRA));
  const seen = new Set<string>();
  const mark = (id: string) => seen.add(id);
  for (const m of models) {
    if (EXTRA[m.id]) mark(m.id);
    if (ROLES[m.id]) (m.roles = ROLES[m.id]), mark(m.id);
    if (MODALITIES_ADD[m.id]) (m.modalities = [...new Set([...(m.modalities ?? ["text"]), ...MODALITIES_ADD[m.id]!])]), mark(m.id);
    if (CONTEXT[m.id]) (m.context_length = CONTEXT[m.id]!), mark(m.id);
    if (KV_8K[m.id] !== undefined) (m.kv_cache = { ...m.kv_cache, gb_at_8k: KV_8K[m.id] }), mark(m.id);
    if (MIN_ENGINE[m.id]) {
      m.engines.min_engine = MIN_ENGINE[m.id];
      if (m.recommended.gguf) m.recommended.gguf.min_engine = MIN_ENGINE[m.id];
      mark(m.id);
    }
    if (NO_GGUF.has(m.id)) (m.recommended.gguf = null), mark(m.id);
    if (UD_QUANT.has(m.id) && m.recommended.gguf && !/^UD-/.test(m.recommended.gguf.quant)) (m.recommended.gguf.quant = `UD-${m.recommended.gguf.quant}`), mark(m.id);
    if (ADD_MLX[m.id]) (m.recommended.mlx = ADD_MLX[m.id]), (m.engines.mlx = true), mark(m.id);
    if (ORNITH_BASE[m.id]) {
      const base = ORNITH_BASE[m.id]!;
      extra.set(m.id, { ...extra.get(m.id), licence: { id: "apache-2.0", url: `https://huggingface.co/${base}/blob/main/LICENSE`, note: `Its card says MIT, but the licence file it links to does not exist. It is built on ${base.split("/")[1]}, which is Apache-2.0: keep Qwen's licence notice when serving it.` } });
      mark(m.id);
    }
    const b = m.benchmarks;
    if (AA_GPQA[m.id] && b) {
      const [score, url] = AA_GPQA[m.id]!;
      b.gpqa_diamond = score;
      b.sources = [{ metric: "gpqa_diamond", url }, ...(b.sources ?? []).map((s) => ({ ...s, metric: (s.metric ?? "").replace(/gpqa_diamond,?\s*/i, "") }))];
      mark(m.id);
    }
    if (AA_SOURCE[m.id] && b) {
      const [metric, url] = AA_SOURCE[m.id]!;
      b.sources = [{ metric, url }, ...(b.sources ?? [])];
      mark(m.id);
    }
  }
  // A correction for a model the research file does not hold is a typo here: fail loudly.
  const named = [...Object.keys(EXTRA), ...Object.keys(ROLES), ...Object.keys(MODALITIES_ADD), ...Object.keys(CONTEXT), ...Object.keys(KV_8K), ...Object.keys(MIN_ENGINE), ...NO_GGUF, ...UD_QUANT, ...Object.keys(ADD_MLX), ...Object.keys(ORNITH_BASE), ...Object.keys(AA_GPQA), ...Object.keys(AA_SOURCE)];
  const missing = named.filter((id) => !seen.has(id));
  if (missing.length) throw new Error(`re-check corrections name models the research file lacks: ${[...new Set(missing)].join(", ")}`);
  return extra;
}
