/**
 * Memory math for a model on this machine (inference-efficiency spec C), shown to the operator line by line:
 *
 *   weights      = parameters × bits per weight / 8            (or the weights file's real size when known)
 *   KV per token = 2 × layers × KV heads × head dim × KV bytes  (keys and values, every layer)
 *   KV budget    = usable memory − weights − runtime overhead
 *   streams      = KV budget × (1 − headroom) / (KV per token × planned context per stream)
 *
 * Usable memory is VRAM × the engine's memory fraction on a GPU, about 70 % of RAM on Apple unified memory (what
 * macOS lets the GPU wire by default), and 60 % of RAM on CPU. Sliding-window layers only hold their window.
 * Mixture-of-experts models need memory for all experts but compute only the active ones.
 */
import type { Hardware } from "./hardware";

export interface ModelArch {
  /** Total parameters. */
  params: number;
  /** Parameters used per token (MoE); equal to params for dense models. */
  activeParams: number;
  layers: number;
  kvHeads: number;
  headDim: number;
  /** Experts per MoE layer, or 0 for a dense model. */
  experts: number;
  /** Layers that attend over a sliding window only, and its length. */
  slidingLayers?: number;
  slidingWindow?: number;
  maxContext: number;
}

/**
 * Architectures of the catalogue models (from each base repo's config.json), so planning works offline. Anything
 * else is read from the Hub with `archFromHfConfig`.
 */
export const KNOWN_ARCH: Record<string, ModelArch> = {
  "qwen/qwen3-8b": { params: 8.19e9, activeParams: 8.19e9, layers: 36, kvHeads: 8, headDim: 128, experts: 0, maxContext: 32768 },
  "qwen/qwen3-4b": { params: 4.02e9, activeParams: 4.02e9, layers: 36, kvHeads: 8, headDim: 128, experts: 0, maxContext: 32768 },
  "openai/gpt-oss-20b": { params: 20.9e9, activeParams: 3.6e9, layers: 24, kvHeads: 8, headDim: 64, experts: 32, slidingLayers: 12, slidingWindow: 128, maxContext: 131072 },
};

/** Read an architecture from a Hugging Face config.json (text config of multimodal models included). */
export function archFromHfConfig(cfg: Record<string, unknown>, totalParams: number, activeParams?: number): ModelArch {
  const c = ((cfg.text_config as Record<string, unknown> | undefined) ?? cfg) as Record<string, number | number[] | string[] | undefined>;
  const num = (k: string) => (typeof c[k] === "number" ? (c[k] as number) : undefined);
  const heads = num("num_attention_heads") ?? 32;
  const layers = num("num_hidden_layers") ?? 32;
  const types = Array.isArray(c.layer_types) ? (c.layer_types as string[]) : [];
  const sliding = types.filter((t) => /sliding/.test(String(t))).length;
  return {
    params: totalParams,
    activeParams: activeParams ?? totalParams,
    layers,
    kvHeads: num("num_key_value_heads") ?? heads,
    headDim: num("head_dim") ?? Math.round((num("hidden_size") ?? 4096) / heads),
    experts: num("num_local_experts") ?? num("num_experts") ?? num("n_routed_experts") ?? 0,
    ...(sliding && num("sliding_window") ? { slidingLayers: sliding, slidingWindow: num("sliding_window") } : {}),
    maxContext: num("max_position_embeddings") ?? 8192,
  };
}

/** Effective bits per weight for a quantization label (GGUF K-quants include their scales). */
export function bitsPerWeight(quant: string): number {
  const q = quant.toLowerCase();
  const table: [RegExp, number][] = [
    [/q4_k_m/, 4.85],
    [/q4_k_s/, 4.58],
    [/q4_0/, 4.55],
    [/q5_k_m/, 5.69],
    [/q6_k/, 6.56],
    [/q8_0/, 8.5],
    [/q3_k_m/, 3.91],
    [/q2_k/, 3.0],
    [/mxfp4/, 4.25],
    [/awq|gptq|int4|4bit|w4a16/, 4.25],
    [/fp8|int8|8bit|w8a8/, 8],
    [/bf16|fp16|f16|half/, 16],
    [/fp32|f32/, 32],
  ];
  for (const [re, b] of table) if (re.test(q)) return b;
  return 16;
}

/** Bytes per KV element for an engine's KV cache dtype. */
export function kvBytes(dtype: string | null | undefined): number {
  const d = (dtype ?? "").toLowerCase();
  if (/fp8|q8|int8/.test(d)) return 1;
  if (/q4|int4/.test(d)) return 0.5625;
  if (/f32|fp32/.test(d)) return 4;
  return 2;
}

export interface Budget {
  kind: "gpu" | "unified" | "cpu";
  totalGb: number;
  fraction: number;
  usableGb: number;
  overheadGb: number;
  /** GPUs the model would be split across (tensor parallel), 1 otherwise. */
  gpus: number;
}

export function memoryBudget(hw: Pick<Hardware, "ramGb" | "gpus" | "unifiedMemory">, o: { gpuFraction?: number; tensorParallel?: number } = {}): Budget {
  if (hw.gpus.length) {
    const tp = Math.max(1, Math.min(o.tensorParallel ?? 1, hw.gpus.length));
    const per = Math.min(...hw.gpus.map((g) => g.vramGb));
    const fraction = o.gpuFraction ?? 0.9;
    return { kind: "gpu", totalGb: per * tp, fraction, usableGb: per * tp * fraction, overheadGb: 1.5 * tp, gpus: tp };
  }
  if (hw.unifiedMemory) return { kind: "unified", totalGb: hw.ramGb, fraction: 0.7, usableGb: hw.ramGb * 0.7, overheadGb: 1, gpus: 1 };
  return { kind: "cpu", totalGb: hw.ramGb, fraction: 0.6, usableGb: hw.ramGb * 0.6, overheadGb: 1, gpus: 1 };
}

export interface Plan {
  model: string;
  params: number;
  quantization: string;
  weightsGb: number;
  weightsFrom: "file" | "parameters";
  kvBytesPerToken: number;
  kvDtype: string;
  budget: Budget;
  kvBudgetGb: number;
  headroom: number;
  contextPerStream: number;
  tokensThatFit: number;
  streams: number;
  fits: boolean;
  /** Human-readable lines: the math, in order. */
  lines: string[];
}

const GB = 1e9;
const fmtGb = (x: number) => `${x.toFixed(x < 10 ? 2 : 1)} GB`;
const fmtN = (x: number) => Math.round(x).toLocaleString("en-US");

/** KV bytes for one token at a given position count, sliding-window layers capped at their window. */
export function kvBytesPerToken(a: ModelArch, dtypeBytes: number): number {
  return 2 * a.layers * a.kvHeads * a.headDim * dtypeBytes;
}

function kvBytesForContext(a: ModelArch, dtypeBytes: number, ctx: number): number {
  const perLayerToken = 2 * a.kvHeads * a.headDim * dtypeBytes;
  const sl = a.slidingLayers ?? 0;
  const full = a.layers - sl;
  return perLayerToken * (full * ctx + sl * Math.min(ctx, a.slidingWindow ?? ctx));
}

export interface PlanInput {
  model: string;
  arch: ModelArch;
  quantization: string;
  /** Real size of the weights file(s), when known. */
  weightsBytes?: number | null;
  hw: Pick<Hardware, "ramGb" | "gpus" | "unifiedMemory">;
  kvDtype?: string | null;
  /** Context to plan per stream; default min(model max, 8192). */
  context?: number;
  headroom?: number;
  maxStreams?: number;
  gpuFraction?: number;
  tensorParallel?: number;
}

export function planModel(i: PlanInput): Plan {
  const a = i.arch;
  const bpw = bitsPerWeight(i.quantization);
  const weightsBytes = i.weightsBytes && i.weightsBytes > 0 ? i.weightsBytes : (a.params * bpw) / 8;
  const weightsFrom = i.weightsBytes && i.weightsBytes > 0 ? "file" : "parameters";
  const kb = kvBytes(i.kvDtype);
  const perTok = kvBytesPerToken(a, kb);
  const budget = memoryBudget(i.hw, { gpuFraction: i.gpuFraction, tensorParallel: i.tensorParallel });
  const headroom = i.headroom ?? 0.1;
  const ctx = Math.min(i.context ?? 8192, a.maxContext);
  const kvBudget = budget.usableGb * GB - weightsBytes - budget.overheadGb * GB;
  const perStream = kvBytesForContext(a, kb, ctx);
  const usableKv = Math.max(0, kvBudget * (1 - headroom));
  const tokens = usableKv / perTok;
  const streams = Math.max(0, Math.min(i.maxStreams ?? 256, Math.floor(usableKv / perStream)));
  const lines = [
    weightsFrom === "file"
      ? `weights      ${fmtGb(weightsBytes / GB)} (the weights file; ${(a.params / 1e9).toFixed(2)}B parameters at ${bpw} bits would be ${fmtGb((a.params * bpw) / 8 / GB)})`
      : `weights      ${(a.params / 1e9).toFixed(2)}B parameters × ${bpw} bits (${i.quantization}) / 8 = ${fmtGb(weightsBytes / GB)}${a.experts ? ` (all ${a.experts} experts; ${(a.activeParams / 1e9).toFixed(1)}B active per token)` : ""}`,
    `KV / token   2 × ${a.layers} layers × ${a.kvHeads} KV heads × ${a.headDim} dims × ${kb} B (${i.kvDtype ?? "bf16"}) = ${fmtN(perTok)} B${a.slidingLayers ? ` (${a.slidingLayers} sliding-window layers hold only ${a.slidingWindow} tokens)` : ""}`,
    `memory       ${fmtGb(budget.totalGb)} ${budget.kind === "gpu" ? `VRAM${budget.gpus > 1 ? ` across ${budget.gpus} GPUs` : ""}` : budget.kind === "unified" ? "unified memory" : "RAM"} × ${budget.fraction} usable = ${fmtGb(budget.usableGb)}`,
    `KV budget    ${fmtGb(budget.usableGb)} − weights ${fmtGb(weightsBytes / GB)} − runtime ${fmtGb(budget.overheadGb)} = ${fmtGb(kvBudget / GB)}${kvBudget > 0 ? `, ${Math.round(headroom * 100)} % kept free → ${fmtGb(usableKv / GB)}` : ""}`,
    kvBudget > 0
      ? `fits         ${fmtN(tokens)} tokens of KV → ${streams} stream${streams === 1 ? "" : "s"} × ${fmtN(ctx)} context (${fmtGb(perStream / GB)} each)`
      : `fits         no: the weights alone need more than the usable memory; pick a smaller quantization or model`,
  ];
  return { model: i.model, params: a.params, quantization: i.quantization, weightsGb: weightsBytes / GB, weightsFrom, kvBytesPerToken: perTok, kvDtype: i.kvDtype ?? "bf16", budget, kvBudgetGb: kvBudget / GB, headroom, contextPerStream: ctx, tokensThatFit: Math.floor(tokens), streams, fits: streams >= 1, lines };
}

/** Quality rank of a quantization tier: higher is closer to the original weights. */
export function quantRank(q: string): number {
  const b = bitsPerWeight(q);
  return b >= 16 ? 4 : b >= 8 ? 3 : b >= 5 ? 2 : 1;
}

/**
 * Pick what to serve: among candidates that fit at least `minStreams` streams at the planned context, the larger model
 * first (a bigger model at 4 bits usually beats a smaller one at 16), then the better quantization tier, then more
 * streams. Falls back to whatever fits at all.
 */
export function recommend(cands: PlanInput[], minStreams = 2): { best: Plan | null; plans: Plan[] } {
  const plans = cands.map(planModel);
  const order = (a: Plan, b: Plan) => b.params - a.params || quantRank(b.quantization) - quantRank(a.quantization) || b.streams - a.streams;
  const ok = plans.filter((p) => p.streams >= minStreams).sort(order);
  return { best: ok[0] ?? plans.filter((p) => p.fits).sort((a, b) => b.streams - a.streams)[0] ?? null, plans };
}
