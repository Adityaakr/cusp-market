/**
 * "Does my machine qualify?" for the provider onboarding card. The rules mirror the node installer
 * (node/install/src/hardware.ts and models.ts): memory for a model is the GPU's VRAM on NVIDIA, about two thirds of
 * unified memory on Apple silicon, and 60% of RAM on a CPU-only machine; each catalogue build needs the weights plus
 * KV cache and headroom. A browser cannot read VRAM, so the person picks their machine; the page only suggests one.
 */

export type MachineKind = "nvidia" | "apple" | "cpu";

export interface Machine {
  kind: MachineKind;
  /** VRAM for an NVIDIA GPU; total RAM for Apple silicon and CPU-only machines. */
  memGb: number;
}

interface Build {
  engine: "ollama" | "vllm";
  quantization: string;
  needGb: number;
  /** vLLM builds: the Hugging Face repo and pinned commit the cloud image serves. */
  repo?: string;
  revision?: string;
}

/** Catalogue builds and what each needs, as node/install/src/models.ts pins them. */
export const BUILDS: { id: string; label: string; builds: Build[] }[] = [
  { id: "qwen/qwen3-8b", label: "Qwen3 8B", builds: [{ engine: "ollama", quantization: "int4", needGb: 8 }, { engine: "vllm", quantization: "bf16", needGb: 22, repo: "Qwen/Qwen3-8B", revision: "b968826d9c46dd6066d109eabc6255188de91218" }] },
  { id: "qwen/qwen3-4b", label: "Qwen3 4B", builds: [{ engine: "ollama", quantization: "bf16", needGb: 11 }, { engine: "vllm", quantization: "bf16", needGb: 12, repo: "Qwen/Qwen3-4B", revision: "1cfa9a7208912126459214e8b04321603b3df60c" }] },
  { id: "openai/gpt-oss-20b", label: "gpt-oss 20B", builds: [{ engine: "ollama", quantization: "mxfp4", needGb: 16 }, { engine: "vllm", quantization: "mxfp4", needGb: 20, repo: "openai/gpt-oss-20b", revision: "6cee5e81ee83917806bbde320786a8fb61efebee" }] },
  { id: "google/gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B", builds: [{ engine: "vllm", quantization: "bf16", needGb: 60, repo: "google/gemma-4-26b-a4b-it", revision: "4d7ae4984b7db7de8f8457170b3f1a419ee76d52" }] },
];

export const MACHINE_PRESETS: { key: string; label: string; machine: Machine }[] = [
  { key: "apple-8", label: "Mac, Apple silicon, 8 GB", machine: { kind: "apple", memGb: 8 } },
  { key: "apple-16", label: "Mac, Apple silicon, 16 GB", machine: { kind: "apple", memGb: 16 } },
  { key: "apple-24", label: "Mac, Apple silicon, 24 GB", machine: { kind: "apple", memGb: 24 } },
  { key: "apple-36", label: "Mac, Apple silicon, 32 to 48 GB", machine: { kind: "apple", memGb: 36 } },
  { key: "apple-64", label: "Mac, Apple silicon, 64 GB or more", machine: { kind: "apple", memGb: 64 } },
  { key: "nvidia-8", label: "NVIDIA GPU, 8 GB (RTX 3070, 4060)", machine: { kind: "nvidia", memGb: 8 } },
  { key: "nvidia-12", label: "NVIDIA GPU, 12 GB (RTX 3060, 4070)", machine: { kind: "nvidia", memGb: 12 } },
  { key: "nvidia-16", label: "NVIDIA GPU, 16 GB (RTX 4080, A4000)", machine: { kind: "nvidia", memGb: 16 } },
  { key: "nvidia-24", label: "NVIDIA GPU, 24 GB (RTX 3090, 4090, L4)", machine: { kind: "nvidia", memGb: 24 } },
  { key: "nvidia-48", label: "NVIDIA GPU, 40 to 48 GB (A100 40G, L40S, A6000)", machine: { kind: "nvidia", memGb: 44 } },
  { key: "nvidia-80", label: "NVIDIA GPU, 80 GB (A100, H100)", machine: { kind: "nvidia", memGb: 80 } },
  { key: "cpu-16", label: "No GPU, 16 GB RAM", machine: { kind: "cpu", memGb: 16 } },
  { key: "cpu-32", label: "No GPU, 32 GB RAM or more", machine: { kind: "cpu", memGb: 32 } },
];

/** Providers `cusp-node cloud up` can rent from (node/cloud/src/gpus.ts PROVIDERS), with the credential each needs. */
export const CLOUD_PROVIDERS = [
  { id: "runpod", label: "RunPod", logo: "/logos/cloud/runpod.svg", auth: "export RUNPOD_API_KEY=<your RunPod API key>" },
  { id: "vast", label: "Vast.ai", logo: "/logos/cloud/vast-ai.svg", auth: "export VAST_API_KEY=<your Vast.ai API key>" },
  { id: "lambda", label: "Lambda", logo: "/logos/cloud/lambda.svg", auth: "export LAMBDA_API_KEY=<your Lambda API key>" },
  { id: "modal", label: "Modal", logo: "/logos/cloud/modal.svg", auth: "modal setup                # sign the modal command in" },
  { id: "aws", label: "AWS", logo: "/logos/cloud/aws.svg", auth: "aws configure              # sign the aws command in" },
  { id: "gcp", label: "Google Cloud", logo: "/logos/cloud/google-cloud.svg", auth: "gcloud auth login          # sign the gcloud command in" },
  { id: "akash", label: "Akash", logo: "/logos/akash.svg", auth: "export AKASH_API_KEY=<your Akash API key>" },
  { id: "ionet", label: "io.net", logo: "/logos/io-net.svg", auth: "export IONET_API_KEY=<your io.net API key>" },
] as const;
export type CloudProviderId = (typeof CLOUD_PROVIDERS)[number]["id"];

/** Rentable GPUs, as node/cloud/src/gpus.ts lists them: usable memory and which providers offer each. */
export const CLOUD_GPUS: { id: string; short: string; label: string; memoryGiB: number; providers: CloudProviderId[] }[] = [
  { id: "l4", short: "L4", label: "NVIDIA L4 24 GB", memoryGiB: 22.5, providers: ["runpod", "modal", "aws", "gcp"] },
  { id: "a10", short: "A10", label: "NVIDIA A10 24 GB", memoryGiB: 22.5, providers: ["modal", "lambda", "aws"] },
  { id: "rtx4090", short: "RTX 4090", label: "NVIDIA RTX 4090 24 GB", memoryGiB: 24, providers: ["runpod", "vast", "akash", "ionet"] },
  { id: "l40s", short: "L40S", label: "NVIDIA L40S 48 GB", memoryGiB: 45, providers: ["runpod", "vast", "modal", "aws", "ionet"] },
  { id: "a100-80gb", short: "A100", label: "NVIDIA A100 80 GB", memoryGiB: 80, providers: ["runpod", "vast", "modal", "akash"] },
  { id: "h100", short: "H100", label: "NVIDIA H100 80 GB", memoryGiB: 79.6, providers: ["runpod", "vast", "lambda", "modal", "aws", "akash", "ionet"] },
];

/** The pinned vLLM build of a model, for the cloud GPU image. */
export function vllmBuild(id: string): { repo: string; revision: string } | null {
  const b = BUILDS.find((m) => m.id === id)?.builds.find((x) => x.engine === "vllm");
  return b?.repo && b.revision ? { repo: b.repo, revision: b.revision } : null;
}

/** Memory available for a model, as the installer reckons it. */
export function modelMemoryGb(m: Machine): number {
  if (m.kind === "nvidia") return m.memGb;
  if (m.kind === "apple") return Math.floor((m.memGb * 2) / 3);
  return Math.floor(m.memGb * 0.6);
}

export interface Qualification {
  qualifies: boolean;
  memoryGb: number;
  /** Each catalogue model this machine can serve, with the build the installer would pick. */
  fits: { id: string; label: string; engine: "ollama" | "vllm"; quantization: string; needGb: number }[];
  /** One line saying why. */
  why: string;
}

export function qualify(m: Machine): Qualification {
  const mem = modelMemoryGb(m);
  const where = m.kind === "nvidia" ? "of VRAM" : m.kind === "apple" ? "of usable unified memory" : "of RAM for a model";
  const fits = BUILDS.flatMap((model) => {
    // vLLM runs on NVIDIA only; prefer it there when it fits (it can reach the re-executed tier).
    const usable = model.builds.filter((b) => b.needGb <= mem && (b.engine === "ollama" || m.kind === "nvidia"));
    const pick = usable.find((b) => b.engine === "vllm") ?? usable[0];
    return pick ? [{ id: model.id, label: model.label, engine: pick.engine, quantization: pick.quantization, needGb: pick.needGb }] : [];
  });
  const smallest = Math.min(...BUILDS.flatMap((x) => x.builds.filter((b) => b.engine === "ollama").map((b) => b.needGb)));
  if (!fits.length) {
    const need = m.kind === "apple" ? Math.ceil((smallest * 3) / 2) : m.kind === "cpu" ? Math.ceil(smallest / 0.6) : smallest;
    return { qualifies: false, memoryGb: mem, fits, why: `About ${mem} GB ${where}; the smallest catalogue build needs ${smallest} GB, so this machine needs at least ${need} GB ${m.kind === "nvidia" ? "of VRAM" : "of RAM"}.` };
  }
  const slow = m.kind === "cpu" ? " CPU-only nodes are slow, so they score low on throughput and get less traffic." : "";
  return { qualifies: true, memoryGb: mem, fits, why: `About ${mem} GB ${where}: enough for ${fits.map((f) => f.label).join(", ")}.${slow}` };
}

export interface ModelFit {
  id: string;
  label: string;
  fits: boolean;
  /** The build the installer would pick when it fits, else the smallest build this kind of machine could run. */
  engine?: "ollama" | "vllm";
  quantization?: string;
  needGb?: number;
  /** When it does not fit: how much more VRAM (NVIDIA) or RAM (Apple silicon, CPU) the machine needs. */
  moreGb?: number;
  /** No build runs on this kind of machine (vLLM-only models need an NVIDIA GPU). */
  nvidiaOnly?: boolean;
}

/** Every catalogue model against this machine: what fits, and for the rest how far off it is. */
export function modelFits(m: Machine): ModelFit[] {
  const mem = modelMemoryGb(m);
  return BUILDS.map((model) => {
    const runnable = model.builds.filter((b) => b.engine === "ollama" || m.kind === "nvidia");
    if (!runnable.length) return { id: model.id, label: model.label, fits: false, nvidiaOnly: true };
    const usable = runnable.filter((b) => b.needGb <= mem);
    const pick = usable.find((b) => b.engine === "vllm") ?? usable[0];
    if (pick) return { id: model.id, label: model.label, fits: true, engine: pick.engine, quantization: pick.quantization, needGb: pick.needGb };
    const least = runnable.reduce((a, b) => (b.needGb < a.needGb ? b : a));
    const total = m.kind === "nvidia" ? least.needGb : m.kind === "apple" ? Math.ceil((least.needGb * 3) / 2) : Math.ceil(least.needGb / 0.6);
    return { id: model.id, label: model.label, fits: false, engine: least.engine, quantization: least.quantization, needGb: least.needGb, moreGb: total - m.memGb };
  });
}

/** A guess from what a browser can see (the WebGL renderer string and platform), for preselecting the picker. */
export function guessMachine(hints: { renderer?: string | null; platform?: string | null; deviceMemoryGb?: number | null }): string | null {
  const r = (hints.renderer ?? "").toLowerCase();
  if (/apple m\d/.test(r) || (/mac/i.test(hints.platform ?? "") && /apple/.test(r))) return "apple-16";
  const vram = r.match(/rtx\s?(\d{4})/);
  if (vram) {
    const n = vram[1]!;
    if (/4090|3090/.test(n)) return "nvidia-24";
    if (/4080|5080/.test(n)) return "nvidia-16";
    if (/3060|4070/.test(n)) return "nvidia-12";
    return "nvidia-8";
  }
  if (/nvidia/.test(r)) return "nvidia-8";
  return null;
}
