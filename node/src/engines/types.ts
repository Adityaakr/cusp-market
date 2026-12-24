/** One local inference engine the node fronts. Every supported engine speaks the standard chat-completions API with streaming. */

export const ENGINE_KINDS = ["llama.cpp", "ollama", "vllm", "sglang", "lmstudio", "mlx", "openai-compatible"] as const;
export type EngineKind = (typeof ENGINE_KINDS)[number];

/** Default local ports, in the order `init` probes them. */
export const DEFAULT_ENGINE_URLS: { kind: EngineKind; url: string }[] = [
  { kind: "ollama", url: "http://127.0.0.1:11434" },
  { kind: "llama.cpp", url: "http://127.0.0.1:8080" },
  { kind: "vllm", url: "http://127.0.0.1:8000" },
  { kind: "sglang", url: "http://127.0.0.1:30000" },
  { kind: "lmstudio", url: "http://127.0.0.1:1234" },
];

export interface EngineModelInfo {
  /** The name to send as `model` to this engine. */
  name: string;
  /** Local weights file, when the engine says (llama.cpp `/props`, SGLang `model_path`). */
  path: string | null;
  /** A Hugging Face repo id the engine reports (vLLM `root`, SGLang `model_path`, LM Studio id), when it has one. */
  repo: string | null;
  contextLength: number | null;
  /** The engine's own quantization label (`Q4_K - Medium`, `Q4_K_M`, `4bit`), raw. */
  quantization: string | null;
  supportsTools: boolean | null;
}

export interface EngineProbe {
  kind: EngineKind;
  url: string;
  version: string | null;
  models: EngineModelInfo[];
  /** Requests the engine runs in parallel, when it says (llama.cpp `total_slots`). */
  slots: number | null;
}

export class EngineError extends Error {
  /** HTTP-like status for the error frame. */
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(message: string, status: number, code: string, retryable: boolean) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface StreamItem {
  /** The chunk exactly as the engine sent it. */
  raw: string;
  chunk: Record<string, unknown>;
}

export type Fetch = typeof fetch;
