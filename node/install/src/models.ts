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
import type { Hardware } from "./hardware";

export interface OllamaBuild {
  /** `ollama pull` name: the pinned GGUF on Hugging Face. */
  pull: string;
  /** Manifest the pull matches (api/src/catalog/models.ts). */
  manifestRoot: string;
  quantization: string;
  downloadGiB: number;
  needGiB: number;
}

export interface VllmBuild {
  repo: string;
  revision: string;
  manifestRoot: string;
  quantization: string;
  /** VRAM for the weights plus a working KV cache. */
  needGiB: number;
  /** `--tool-call-parser` for vLLM, or null when tool calls are not offered on this build. */
  toolParser: string | null;
}

export interface CatalogModel {
  /** CUSP model id, `author/slug`. */
  id: string;
  label: string;
  /** Served on day one by the CUSP house nodes, so buyers already ask for it (docs/spec.md section 12). */
  launch: boolean;
  ollama: OllamaBuild | null;
  vllm: VllmBuild | null;
}

export const CATALOG: CatalogModel[] = [
  {
    id: "qwen/qwen3-8b",
    label: "Qwen3 8B",
    launch: true,
    ollama: { pull: "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", manifestRoot: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", quantization: "int4", downloadGiB: 4.7, needGiB: 8 },
    vllm: { repo: "Qwen/Qwen3-8B", revision: "b968826d9c46dd6066d109eabc6255188de91218", manifestRoot: "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e", quantization: "bf16", needGiB: 22, toolParser: "hermes" },
  },
  {
    id: "qwen/qwen3-4b",
    label: "Qwen3 4B",
    launch: false,
    ollama: { pull: "hf.co/unsloth/Qwen3-4B-GGUF:BF16", manifestRoot: "2d4972f91e876cc47330bc22662415c8acb29fc955639f4201f84fc3f8c3e503", quantization: "bf16", downloadGiB: 7.5, needGiB: 11 },
    vllm: { repo: "Qwen/Qwen3-4B", revision: "1cfa9a7208912126459214e8b04321603b3df60c", manifestRoot: "7b8560a1e603745e261ff8570530afe903940bc3eef96c51961f179e385e2955", quantization: "bf16", needGiB: 12, toolParser: "hermes" },
  },
  {
    id: "openai/gpt-oss-20b",
    label: "gpt-oss 20B",
    launch: true,
    ollama: { pull: "hf.co/ggml-org/gpt-oss-20b-GGUF:MXFP4", manifestRoot: "8440b4a9771dbc1c0a101e1eb197a68a1fd76d049f35abd05c4067d11cec5425", quantization: "mxfp4", downloadGiB: 11.3, needGiB: 16 },
    vllm: { repo: "openai/gpt-oss-20b", revision: "6cee5e81ee83917806bbde320786a8fb61efebee", manifestRoot: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f", quantization: "mxfp4", needGiB: 20, toolParser: "openai" },
  },
  {
    id: "google/gemma-4-26b-a4b-it",
    label: "Gemma 4 26B A4B",
    launch: true,
    ollama: null,
    vllm: { repo: "google/gemma-4-26b-a4b-it", revision: "4d7ae4984b7db7de8f8457170b3f1a419ee76d52", manifestRoot: "49c12d75d429c62b6d4e072d4ad628f4b78444d39b61acb23969a6a8ec0da541", quantization: "bf16", needGiB: 60, toolParser: null },
  },
];

export type EngineChoice = "ollama" | "vllm";

export interface Recommendation {
  model: CatalogModel;
  engine: EngineChoice;
  /** One sentence for the operator: why this model and engine. */
  why: string;
}

const gib = (mib: number) => mib / 1024;

function need(m: CatalogModel, engine: EngineChoice): number {
  const b = engine === "vllm" ? m.vllm : m.ollama;
  return b ? b.needGiB : Infinity;
}

/** Models with a build for this engine that fits this machine, smallest first. */
export function fitting(h: Hardware, engine: EngineChoice = "ollama"): CatalogModel[] {
  const mem = gib(h.modelMemoryMiB);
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
  const pick = [...o].reverse().find((m) => m.launch) ?? o.at(-1)!;
  const where = h.accelerator === "cpu" ? "RAM (CPU only, so expect a low tokens-per-second score)" : h.accelerator === "apple" ? "usable unified memory" : "VRAM";
  return { model: pick, engine: "ollama", why: `${pick.label} is the largest launch model that fits in ${Math.floor(gib(h.modelMemoryMiB))} GB of ${where}.` };
}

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
