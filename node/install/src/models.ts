/**
 * The models the installer offers, smallest first, and how to pick one for a machine.
 *
 * Ollama tags and download sizes were read from ollama.com/library/{qwen3,gpt-oss,gemma4}/tags on 2026-12-24.
 * `needGiB` is the download plus room for the KV cache at the context the node advertises and for the OS; it is a
 * rule of thumb, and `cusp-node quickstart --model` overrides it. The CUSP model id is the gateway's catalogue id
 * (docs/spec.md section 3); the node pins the manifest for it during `init`.
 */
import type { Hardware } from "./hardware";

export interface CatalogModel {
  /** CUSP model id, `author/slug`. */
  id: string;
  label: string;
  /** Ollama tag (default quantization is Q4_K_M, or MXFP4 for gpt-oss). */
  ollama: string;
  quantization: string;
  downloadGiB: number;
  needGiB: number;
  /** Hugging Face repo vLLM serves on an NVIDIA machine. */
  hf: string;
  /** Minimum VRAM for the vLLM build in GiB (bf16 weights or the published quantization, plus KV cache). */
  vllmNeedGiB: number;
  /** Served on day one by the CUSP house nodes, so routing demand exists (docs/spec.md section 12). */
  launch: boolean;
}

export const CATALOG: CatalogModel[] = [
  { id: "qwen/qwen3-1.7b", label: "Qwen3 1.7B", ollama: "qwen3:1.7b", quantization: "q4_k_m", downloadGiB: 1.4, needGiB: 3, hf: "Qwen/Qwen3-1.7B", vllmNeedGiB: 8, launch: false },
  { id: "qwen/qwen3-4b", label: "Qwen3 4B", ollama: "qwen3:4b", quantization: "q4_k_m", downloadGiB: 2.5, needGiB: 5, hf: "Qwen/Qwen3-4B", vllmNeedGiB: 12, launch: false },
  { id: "qwen/qwen3-8b", label: "Qwen3 8B", ollama: "qwen3:8b", quantization: "q4_k_m", downloadGiB: 5.2, needGiB: 8, hf: "Qwen/Qwen3-8B", vllmNeedGiB: 22, launch: true },
  { id: "openai/gpt-oss-20b", label: "gpt-oss 20B", ollama: "gpt-oss:20b", quantization: "mxfp4", downloadGiB: 14, needGiB: 16, hf: "openai/gpt-oss-20b", vllmNeedGiB: 20, launch: true },
  { id: "google/gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B", ollama: "gemma4:26b-a4b", quantization: "q4_k_m", downloadGiB: 18, needGiB: 22, hf: "google/gemma-4-26b-a4b-it", vllmNeedGiB: 60, launch: true },
];

export type EngineChoice = "ollama" | "vllm";

export interface Recommendation {
  model: CatalogModel;
  engine: EngineChoice;
  /** One sentence for the operator: why this model and engine. */
  why: string;
}

const gib = (mib: number) => mib / 1024;

/** Models that fit this machine on the given engine, smallest first. */
export function fitting(h: Hardware, engine: EngineChoice = "ollama"): CatalogModel[] {
  const mem = gib(h.modelMemoryMiB);
  return CATALOG.filter((m) => (engine === "vllm" ? m.vllmNeedGiB : m.needGiB) <= mem);
}

/**
 * The largest launch model that fits, else the largest model that fits, else null (the machine is too small to
 * earn). NVIDIA on Linux gets vLLM when a launch model fits in VRAM under it, because only vLLM endpoints can reach
 * the re-executed tier (docs/spec.md section 6); everything else gets Ollama.
 */
export function recommend(h: Hardware): Recommendation | null {
  const nvidiaLinux = h.accelerator === "nvidia" && h.os === "linux";
  if (nvidiaLinux) {
    const pick = [...fitting(h, "vllm")].reverse().find((m) => m.launch);
    if (pick) return { model: pick, engine: "vllm", why: `${pick.label} fits in ${Math.floor(gib(h.modelMemoryMiB))} GB of VRAM under vLLM, the engine that can reach the re-executed tier.` };
  }
  const o = fitting(h, "ollama");
  if (!o.length) return null;
  const pick = [...o].reverse().find((m) => m.launch) ?? o.at(-1)!;
  const where = h.accelerator === "cpu" ? "RAM (CPU only, so expect a low tokens-per-second score)" : h.accelerator === "apple" ? "usable unified memory" : "VRAM";
  return { model: pick, engine: "ollama", why: `${pick.label} is the largest launch model that fits in ${Math.floor(gib(h.modelMemoryMiB))} GB of ${where}.` };
}

export function findModel(idOrTag: string): CatalogModel | undefined {
  const k = idOrTag.trim().toLowerCase();
  return CATALOG.find((m) => m.id === k || m.ollama === k || m.hf.toLowerCase() === k);
}
