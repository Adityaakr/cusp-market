/**
 * Engine presets (inference-efficiency spec C): how to launch each engine so the features that matter most are on.
 *
 * - Continuous batching: new requests join the running batch between decode steps.
 * - Chunked prefill: long prompts are prefilled in slices, so they do not stall everyone's decode.
 * - Prefix caching / PagedAttention: KV blocks of a shared prompt prefix are reused across requests.
 * - FlashAttention kernels.
 *
 * Context and stream count come from the memory plan (sizing.ts). For multi-GPU machines the policy is:
 * - replicas by default, one engine per GPU, when the model fits on one GPU;
 * - tensor parallelism only when it does not fit, and only over NVLink (over PCIe it is slow; the preset warns);
 * - expert parallelism for mixture-of-experts models split across GPUs.
 * Speculative decoding is offered as a variant, enabled only after `cusp-node bench --spec` shows it pays.
 */
import { ggufLabel } from "./catalog";
import type { EngineKind } from "./engines/types";
import type { Hardware } from "./hardware";
import type { Plan } from "./sizing";

export interface PresetInput {
  engine: EngineKind;
  /** CUSP model id, e.g. qwen/qwen3-8b. */
  model: string;
  /** Hugging Face repo and commit of the pinned build, and the GGUF file when there is one. */
  repo: string;
  commit?: string | null;
  file?: string | null;
  /** Name the engine should serve the model under (what `init` maps). */
  servedName: string;
  plan: Plan;
  hw: Pick<Hardware, "gpus" | "interconnect" | "unifiedMemory">;
  experts?: number;
  port?: number;
}

export interface Preset {
  engine: EngineKind;
  /** Shell command line(s) to start the engine. */
  commands: string[];
  env: Record<string, string>;
  /** Engine URLs the node should talk to (one per replica). */
  urls: string[];
  replicas: number;
  tensorParallel: number;
  expertParallel: boolean;
  /** Which efficiency features this launch turns on, and which the engine lacks. */
  features: { continuousBatching: boolean; chunkedPrefill: boolean; prefixCaching: boolean; flashAttention: boolean };
  /** A speculative-decoding variant of the first command, for `cusp-node bench --spec` to measure. */
  speculative: string | null;
  notes: string[];
}

const family = (model: string) => (/qwen3/i.test(model) ? "qwen3" : /gpt-oss/i.test(model) ? "gpt-oss" : /gemma/i.test(model) ? "gemma" : /llama/i.test(model) ? "llama" : "other");
const q = (s: string) => (/^[\w./:@=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** Replicas or tensor parallel, from the plan and the GPUs. */
export function parallelism(i: Pick<PresetInput, "plan" | "hw" | "experts">): { replicas: number; tensorParallel: number; expertParallel: boolean; notes: string[] } {
  const n = i.hw.gpus.length;
  const notes: string[] = [];
  if (n <= 1) return { replicas: 1, tensorParallel: 1, expertParallel: false, notes };
  const perGpu = Math.min(...i.hw.gpus.map((g) => g.vramGb)) * i.plan.budget.fraction;
  if (i.plan.weightsGb + i.plan.budget.overheadGb / Math.max(1, i.plan.budget.gpus) < perGpu * 0.8) {
    notes.push(`the model fits on one GPU: ${n} replicas (one engine per GPU) give ${n}× the streams with no cross-GPU traffic`);
    return { replicas: n, tensorParallel: 1, expertParallel: false, notes };
  }
  let tp = 2;
  while (tp < n && i.plan.weightsGb / tp > perGpu * 0.8) tp *= 2;
  tp = Math.min(tp, n);
  if (i.hw.interconnect !== "nvlink") notes.push(`the model needs ${tp} GPUs and they are linked over PCIe: tensor parallelism will be slow; prefer a smaller quantization that fits one GPU`);
  else notes.push(`the model needs ${tp} GPUs: tensor parallel over NVLink`);
  const replicas = Math.max(1, Math.floor(n / tp));
  const ep = (i.experts ?? 0) > 0;
  if (ep) notes.push("mixture-of-experts: experts are spread across the GPUs (expert parallel) instead of slicing every matrix");
  return { replicas, tensorParallel: tp, expertParallel: ep, notes };
}

export function enginePreset(i: PresetInput): Preset {
  const port = i.port ?? defaultPort(i.engine);
  const fam = family(i.model);
  const par = parallelism(i);
  const ctx = i.plan.contextPerStream;
  const streams = Math.max(1, i.plan.streams);
  const notes = [...par.notes];
  const env: Record<string, string> = {};
  const commands: string[] = [];
  const urls: string[] = [];
  let speculative: string | null = null;
  let features = { continuousBatching: true, chunkedPrefill: true, prefixCaching: true, flashAttention: true };

  switch (i.engine) {
    case "vllm": {
      const tool = fam === "qwen3" ? ["--enable-auto-tool-choice", "--tool-call-parser", "hermes"] : fam === "llama" ? ["--enable-auto-tool-choice", "--tool-call-parser", "llama3_json"] : [];
      const reasoning = fam === "qwen3" ? ["--reasoning-parser", "qwen3"] : [];
      const base = ["vllm", "serve", i.repo, ...(i.commit ? ["--revision", i.commit] : []), "--served-model-name", i.servedName, "--max-model-len", String(ctx), "--max-num-seqs", String(streams), "--gpu-memory-utilization", String(i.plan.budget.fraction), "--enable-prefix-caching", "--enable-chunked-prefill", ...(par.tensorParallel > 1 ? ["--tensor-parallel-size", String(par.tensorParallel)] : []), ...(par.expertParallel && par.tensorParallel > 1 ? ["--enable-expert-parallel"] : []), ...tool, ...reasoning];
      for (let r = 0; r < par.replicas; r++) {
        const devs = Array.from({ length: par.tensorParallel }, (_, k) => r * par.tensorParallel + k).join(",");
        const p = port + r;
        commands.push(`${i.hw.gpus.length > 1 ? `CUDA_VISIBLE_DEVICES=${devs} ` : ""}${[...base, "--port", String(p)].map(q).join(" ")}`);
        urls.push(`http://127.0.0.1:${p}`);
      }
      speculative = `${commands[0]} --speculative-config ${q(JSON.stringify({ method: "ngram", num_speculative_tokens: 4, prompt_lookup_max: 4 }))}`;
      notes.push("vLLM: continuous batching and PagedAttention are always on; FlashAttention is the default kernel on Ampere and newer");
      break;
    }
    case "sglang": {
      const tool = fam === "qwen3" ? ["--tool-call-parser", "qwen25"] : fam === "llama" ? ["--tool-call-parser", "llama3"] : fam === "gpt-oss" ? ["--tool-call-parser", "gpt-oss"] : [];
      const reasoning = fam === "qwen3" ? ["--reasoning-parser", "qwen3"] : fam === "gpt-oss" ? ["--reasoning-parser", "gpt-oss"] : [];
      const base = ["python", "-m", "sglang.launch_server", "--model-path", i.repo, ...(i.commit ? ["--revision", i.commit] : []), "--served-model-name", i.servedName, "--context-length", String(ctx), "--max-running-requests", String(streams), "--mem-fraction-static", String(Math.min(0.88, i.plan.budget.fraction)), "--chunked-prefill-size", "8192", ...(par.tensorParallel > 1 ? ["--tp", String(par.tensorParallel)] : []), ...(par.expertParallel && par.tensorParallel > 1 ? ["--ep", String(par.tensorParallel)] : []), ...tool, ...reasoning];
      for (let r = 0; r < par.replicas; r++) {
        const devs = Array.from({ length: par.tensorParallel }, (_, k) => r * par.tensorParallel + k).join(",");
        const p = port + r;
        commands.push(`${i.hw.gpus.length > 1 ? `CUDA_VISIBLE_DEVICES=${devs} ` : ""}${[...base, "--port", String(p)].map(q).join(" ")}`);
        urls.push(`http://127.0.0.1:${p}`);
      }
      speculative = `${commands[0]} --speculative-algorithm NGRAM --speculative-num-draft-tokens 4`;
      notes.push("SGLang: RadixAttention prefix caching and continuous batching are on by default; FlashInfer kernels");
      break;
    }
    case "llama.cpp":
    case "mlx": {
      if (i.engine === "llama.cpp" || i.file) {
        // llama-server splits -c across its slots, so the total is context × streams.
        const model = i.file ? ["-hf", `${i.repo}${ggufLabel(i.file) ? `:${ggufLabel(i.file)}` : ""}`] : ["-hf", i.repo];
        const cmd = ["llama-server", ...model, "--alias", i.servedName, "-c", String(ctx * streams), "-np", String(streams), "--cont-batching", "--flash-attn", "on", "--cache-reuse", "256", "-ngl", "999", "--jinja", "--metrics", "--host", "127.0.0.1", "--port", String(port)];
        commands.push(cmd.map(q).join(" "));
        urls.push(`http://127.0.0.1:${port}`);
        speculative = `${commands[0]} -hfd <a small draft model of the same family> --draft-max 8 --draft-min 1`;
        notes.push("llama.cpp: every slot keeps its prompt cache; --cache-reuse also reuses shifted prefixes. It has no chunked prefill (prefill runs in -ub sized batches)");
        features = { ...features, chunkedPrefill: false };
        if (i.engine === "mlx") notes.push("MLX: llama.cpp with Metal serves GGUF builds with continuous batching; mlx_lm.server handles one request at a time");
      } else {
        commands.push(["mlx_lm.server", "--model", i.repo, "--host", "127.0.0.1", "--port", String(port)].map(q).join(" "));
        urls.push(`http://127.0.0.1:${port}`);
        features = { continuousBatching: false, chunkedPrefill: false, prefixCaching: true, flashAttention: false };
        notes.push("mlx_lm.server reuses the prompt cache but serves one request at a time: set capacity 1, or serve a GGUF build with llama.cpp");
      }
      break;
    }
    case "ollama": {
      Object.assign(env, { OLLAMA_NUM_PARALLEL: String(streams), OLLAMA_CONTEXT_LENGTH: String(ctx), OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KEEP_ALIVE: "-1", OLLAMA_HOST: `127.0.0.1:${port}` });
      commands.push(`${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")} ollama serve`);
      commands.push(`ollama pull hf.co/${i.repo}${ggufLabel(i.file ?? null) ? `:${ggufLabel(i.file ?? null)}` : ""}`);
      urls.push(`http://127.0.0.1:${port}`);
      features = { ...features, chunkedPrefill: false };
      notes.push("Ollama: OLLAMA_NUM_PARALLEL slots share one model load; KEEP_ALIVE=-1 keeps it warm so no request pays a cold load");
      break;
    }
    case "lmstudio": {
      commands.push(`lms load ${q(i.servedName)} --context-length ${ctx} --gpu max`, `lms server start --port ${port}`);
      urls.push(`http://127.0.0.1:${port}`);
      features = { continuousBatching: false, chunkedPrefill: false, prefixCaching: true, flashAttention: true };
      notes.push("LM Studio: turn on Flash Attention in the model's load settings; parallel requests depend on the runtime version");
      break;
    }
    default:
      urls.push(`http://127.0.0.1:${port}`);
      notes.push("generic OpenAI-compatible server: turn on continuous batching, prefix caching and FlashAttention if it has them, and stream usage (stream_options.include_usage)");
  }
  if (!i.plan.fits) notes.unshift(`does not fit: ${i.plan.lines.at(-1)!.replace(/^fits\s+/, "")}`);
  return { engine: i.engine, commands, env, urls, replicas: urls.length, tensorParallel: par.tensorParallel, expertParallel: par.expertParallel, features, speculative, notes };
}

export function defaultPort(e: EngineKind): number {
  return { "llama.cpp": 8080, mlx: 8080, ollama: 11434, vllm: 8000, sglang: 30000, lmstudio: 1234, "openai-compatible": 8000 }[e] ?? 8000;
}

/**
 * Speculative decoding pays when the speed-up beats 1. With acceptance rate α, k draft tokens per step and a draft
 * that costs c of a target forward pass, the expected tokens per step are (1 − α^(k+1)) / (1 − α) and the step costs
 * k·c + 1 target passes (Leviathan et al. 2023).
 */
export function specSpeedup(alpha: number, k: number, c: number): number {
  const tokens = alpha >= 1 ? k + 1 : (1 - alpha ** (k + 1)) / (1 - alpha);
  return tokens / (k * c + 1);
}

/** The acceptance rate at which speculation breaks even (speed-up 1), by bisection. */
export function specBreakEven(k: number, c: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (specSpeedup(mid, k, c) < 1) lo = mid;
    else hi = mid;
  }
  return Math.round(hi * 1000) / 1000;
}
