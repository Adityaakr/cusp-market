/**
 * Will this model run on that GPU, with how much context and how many chats at once?
 *
 * GPU memory holds three things: the weights, the KV cache (what the model remembers of every open chat), and working
 * space. Weights and working space are fixed, so the KV cache gets the rest, and that sets the concurrency:
 *
 *   KV bytes per token = 2 (key and value) x layers x KV heads x head size x bytes per number
 *   KV cache           = GPU memory x 0.90 - weights - working space
 *
 * Layers with a sliding window stop growing at the window, so long chats cost less on those models.
 */
import { findModel } from "../../install/src/models";
import { estimateCapacity } from "../../src/capacity";
import type { Gpu } from "./gpus";

export const GIB = 1024 ** 3;

/** Attention layers that share a shape. `window` caps how many tokens a sliding layer keeps. */
export interface LayerGroup {
  layers: number;
  kvHeads: number;
  headDim: number;
  window?: number;
}

export interface ModelShape {
  id: string;
  /** Bytes of the safetensors files at the pinned revision. */
  weightBytes: number;
  groups: LayerGroup[];
  /** Longest context the CUSP catalogue lists. */
  contextLength: number;
}

/** From each pinned revision's config.json and file sizes on Hugging Face, read 2026-12-24. */
export const SHAPES: ModelShape[] = [
  { id: "qwen/qwen3-8b", weightBytes: 16_381_516_776, groups: [{ layers: 36, kvHeads: 8, headDim: 128 }], contextLength: 32_768 },
  { id: "qwen/qwen3-4b", weightBytes: 8_044_982_000, groups: [{ layers: 36, kvHeads: 8, headDim: 128 }], contextLength: 32_768 },
  {
    id: "openai/gpt-oss-20b",
    weightBytes: 13_761_316_904,
    groups: [
      { layers: 12, kvHeads: 8, headDim: 64 },
      { layers: 12, kvHeads: 8, headDim: 64, window: 128 },
    ],
    contextLength: 131_072,
  },
  {
    id: "google/gemma-4-26b-a4b-it",
    weightBytes: 51_612_009_916,
    groups: [
      { layers: 5, kvHeads: 2, headDim: 512 },
      { layers: 25, kvHeads: 8, headDim: 256, window: 1024 },
    ],
    contextLength: 262_144,
  },
];

export const shapeOf = (id: string): ModelShape | undefined => SHAPES.find((s) => s.id === id);

/** KV cache bytes one chat of `tokens` tokens holds. 2 bytes per number is bf16, vLLM's default. */
export function kvBytes(groups: LayerGroup[], tokens: number, bytesPerNumber = 2): number {
  return groups.reduce((s, g) => s + 2 * g.layers * g.kvHeads * g.headDim * bytesPerNumber * Math.min(tokens, g.window ?? Infinity), 0);
}

/** Total GPU memory for a set of open chats: the sum the formula above starts from. */
export function memoryNeeded(weightBytes: number, groups: LayerGroup[], chats: number, tokensEach: number, workingBytes: number): number {
  return weightBytes + chats * kvBytes(groups, tokensEach) + workingBytes;
}

/** vLLM's `--gpu-memory-utilization`. The rest is left for the driver and CUDA. */
export const GPU_MEMORY_UTILIZATION = 0.9;
/** Activations and CUDA graphs, per GPU, inside vLLM's share. A working figure, not a guarantee. */
export const WORKING_BYTES = 1.5 * GIB;
/** Context to plan concurrency with: most chats are far shorter than the maximum. */
export const TYPICAL_CHAT_TOKENS = 4_096;
/** A node with less context than this refuses too many requests to be worth renting. */
export const MIN_CONTEXT = 8_192;
export const DEFAULT_CONTEXT = 32_768;

export interface Sizing {
  model: string;
  gpu: Gpu;
  gpus: number;
  fits: boolean;
  weightsGiB: number;
  /** Memory left for the KV cache, over all GPUs. */
  kvGiB: number;
  /** `--max-model-len`: vLLM refuses to start if one full-length chat does not fit in the KV cache. */
  maxModelLen: number;
  /** Chats of TYPICAL_CHAT_TOKENS that memory allows. */
  memoryChats: number;
  /** Requests to accept at once: what memory allows, up to the number that keeps each one fast on this class of card. */
  capacity: number;
  why: string;
}

const round = (x: number, d = 1) => Number(x.toFixed(d));

export function sizeFor(model: string, gpu: Gpu, gpus = 1, context = DEFAULT_CONTEXT): Sizing {
  const shape = shapeOf(model);
  if (!shape) throw new Error(`no memory figures for ${model}; known models: ${SHAPES.map((s) => s.id).join(", ")}`);
  if (!Number.isInteger(gpus) || gpus < 1 || (gpus & (gpus - 1)) !== 0) throw new Error("--gpus must be 1, 2, 4 or 8: vLLM splits a model evenly across GPUs");
  const kv = gpus * (gpu.memoryGiB * GIB * GPU_MEMORY_UTILIZATION - WORKING_BYTES) - shape.weightBytes;
  const longest = (budget: number, cap: number): number => {
    // kvBytes grows with tokens, so search for the longest chat that fits, in steps of 1,024 tokens.
    let lo = 0;
    let hi = Math.floor(cap / 1024);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (kvBytes(shape.groups, mid * 1024) <= budget) lo = mid;
      else hi = mid - 1;
    }
    return lo * 1024;
  };
  const wanted = Math.min(context, shape.contextLength);
  const maxModelLen = kv > 0 ? longest(kv, wanted) : 0;
  const fits = maxModelLen >= Math.min(MIN_CONTEXT, wanted);
  const typical = Math.min(TYPICAL_CHAT_TOKENS, maxModelLen || TYPICAL_CHAT_TOKENS);
  const memoryChats = fits ? Math.max(1, Math.floor(kv / kvBytes(shape.groups, typical))) : 0;
  const fast = estimateCapacity({ kind: "vllm", slots: null }, { ramGb: 0, gpus: [{ name: gpu.label, vramGb: gpus * gpu.memoryGiB }] }).capacity;
  const capacity = Math.min(memoryChats, fast);
  const weightsGiB = round(shape.weightBytes / GIB);
  const kvGiB = round(Math.max(0, kv) / GIB);
  const have = `${gpus > 1 ? `${gpus} x ` : ""}${gpu.label}`;
  const why = fits
    ? `${weightsGiB} GiB of weights leave ${kvGiB} GiB for chats on ${have}: up to ${maxModelLen} tokens each, room for ${memoryChats} at ${typical} tokens, ${capacity} accepted at once`
    : `${weightsGiB} GiB of weights do not leave room on ${have} (${round(gpus * gpu.memoryGiB)} GiB) for even one ${Math.min(MIN_CONTEXT, wanted)}-token chat`;
  return { model, gpu, gpus, fits, weightsGiB, kvGiB, maxModelLen, memoryChats, capacity, why };
}

/** vLLM's arguments for a pinned build at this size. The all-in-one image, Helm chart and cloud-init use the same ones. */
export function vllmArgs(s: Sizing): string[] {
  const build = findModel(s.model)?.vllm;
  if (!build) throw new Error(`${s.model} has no pinned vLLM build`);
  return [
    "--model", build.repo,
    "--revision", build.revision,
    "--served-model-name", build.repo,
    "--max-model-len", String(s.maxModelLen),
    "--gpu-memory-utilization", String(GPU_MEMORY_UTILIZATION),
    "--tensor-parallel-size", String(s.gpus),
    ...(build.toolParser ? ["--enable-auto-tool-choice", "--tool-call-parser", build.toolParser] : []),
  ];
}
