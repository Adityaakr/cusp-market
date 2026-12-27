/**
 * What each engine answers: probe endpoints and streamed chat completions, written in each engine's wire format
 * (field names, `usage: null` on every vLLM chunk, Ollama's `fp_ollama` and whole tool calls, llama.cpp's
 * `timings`, SGLang's `matched_stop`, LM Studio's `/api/v0/models`). The llama.cpp usage chunk is copied from a
 * llama-server b11669 run on 2026-12-24. The others follow each project's documented OpenAI-compatible output and are
 * not captures: replace them with captures from live engines when they can run.
 */

export interface EngineFixture {
  kind: string;
  /** Probe responses by `METHOD path`. */
  probe: Record<string, unknown>;
  version: string | null;
  models: string[];
  /** Chat streams by scenario. */
  streams: Record<"text" | "tools" | "json", unknown[]>;
}

const t = 1798069328;
const wrap = (base: Record<string, unknown>, chunks: Record<string, unknown>[]) => chunks.map((c) => ({ ...base, ...c }));

export const FIXTURES: Record<string, EngineFixture> = {
  "llama.cpp": {
    kind: "llama.cpp",
    version: "b11669-620d2225c",
    models: ["qwen3-8b"],
    probe: {
      "GET /props": { total_slots: 4, model_alias: "qwen3-8b", model_ftype: "Q4_K - Medium", model_path: "/models/Qwen3-8B-Q4_K_M.gguf", build_info: "b11669-620d2225c", default_generation_settings: { n_ctx: 4096 }, chat_template_caps: { supports_tools: true, supports_parallel_tool_calls: true } },
      "GET /v1/models": { object: "list", data: [{ id: "qwen3-8b", aliases: ["qwen3-8b"], object: "model", owned_by: "llamacpp", meta: { n_ctx: 4096, n_ctx_train: 40960, ftype: "Q4_K - Medium" } }] },
    },
    streams: {
      text: wrap({ created: t, id: "chatcmpl-0Zq9Lk9lnS4hOUvXzS8BxB12TGNxscPJ", model: "qwen3-8b", system_fingerprint: "b11669-620d2225c", object: "chat.completion.chunk" }, [
        { choices: [{ finish_reason: null, index: 0, delta: { role: "assistant", content: null } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { reasoning_content: "The user wants" } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { reasoning_content: " three words." } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { content: "Hi" } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { content: " there," } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { content: " friend!" } }] },
        { choices: [{ finish_reason: "stop", index: 0, delta: {} }] },
        { choices: [], usage: { completion_tokens: 11, prompt_tokens: 19, total_tokens: 30, prompt_tokens_details: { cached_tokens: 0 } }, timings: { cache_n: 0, prompt_n: 19, prompt_ms: 191.286, predicted_n: 11, predicted_ms: 550.018 } },
      ]),
      tools: wrap({ created: t, id: "chatcmpl-tools", model: "qwen3-8b", system_fingerprint: "b11669-620d2225c", object: "chat.completion.chunk" }, [
        { choices: [{ finish_reason: null, index: 0, delta: { role: "assistant", content: null } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { tool_calls: [{ index: 0, id: "fJ3kd9", type: "function", function: { name: "get_weather", arguments: "" } }] } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] } }] },
        { choices: [{ finish_reason: "tool_calls", index: 0, delta: {} }] },
        { choices: [], usage: { completion_tokens: 21, prompt_tokens: 160, total_tokens: 181, prompt_tokens_details: { cached_tokens: 128 } } },
      ]),
      json: wrap({ created: t, id: "chatcmpl-json", model: "qwen3-8b", object: "chat.completion.chunk" }, [
        { choices: [{ finish_reason: null, index: 0, delta: { role: "assistant", content: null } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { content: '{"colour":' } }] },
        { choices: [{ finish_reason: null, index: 0, delta: { content: ' "blue"}' } }] },
        { choices: [{ finish_reason: "stop", index: 0, delta: {} }] },
        { choices: [], usage: { completion_tokens: 7, prompt_tokens: 30, total_tokens: 37, prompt_tokens_details: { cached_tokens: 0 } } },
      ]),
    },
  },
  ollama: {
    kind: "ollama",
    version: "0.13.5",
    models: ["qwen3:8b", "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"],
    probe: {
      "GET /api/version": { version: "0.13.5" },
      "GET /api/tags": {
        models: [
          { name: "qwen3:8b", model: "qwen3:8b", size: 5225388164, digest: "500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41", details: { format: "gguf", family: "qwen3", parameter_size: "8.2B", quantization_level: "Q4_K_M" } },
          { name: "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", model: "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", size: 5027783488, digest: "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785", details: { format: "gguf", family: "qwen3", parameter_size: "8.19B", quantization_level: "unknown" } },
          // Ollama cloud models: listed by Ollama, never by the node (they run on someone else's servers).
          { name: "glm-5.2:cloud", model: "glm-5.2:cloud", size: 380, remote_model: "glm-5.2", remote_host: "https://ollama.com:443", details: { format: "", family: "" } },
          { name: "gpt-oss:120b-cloud", model: "gpt-oss:120b-cloud", size: 384, details: { format: "", family: "" } },
        ],
      },
      "POST /api/show": { model_info: { "general.architecture": "qwen3", "qwen3.context_length": 40960 }, capabilities: ["completion", "tools", "thinking"] },
      "GET /v1/models": { object: "list", data: [{ id: "qwen3:8b", object: "model", created: t, owned_by: "library" }] },
    },
    streams: {
      text: wrap({ id: "chatcmpl-419", object: "chat.completion.chunk", created: t, model: "qwen3:8b", system_fingerprint: "fp_ollama" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "", reasoning: "Okay, three" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: "", reasoning: " words." }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: " to you!" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 17, completion_tokens: 24, total_tokens: 41 } },
      ]),
      tools: wrap({ id: "chatcmpl-77", object: "chat.completion.chunk", created: t, model: "qwen3:8b", system_fingerprint: "fp_ollama" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "", tool_calls: [{ id: "call_pz2ql1ul", index: 0, type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 152, completion_tokens: 19, total_tokens: 171 } },
      ]),
      json: wrap({ id: "chatcmpl-80", object: "chat.completion.chunk", created: t, model: "qwen3:8b", system_fingerprint: "fp_ollama" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "{" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: '"colour": "blue"}' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 31, completion_tokens: 8, total_tokens: 39 } },
      ]),
    },
  },
  vllm: {
    kind: "vllm",
    version: "0.11.2",
    models: ["Qwen/Qwen3-8B"],
    probe: {
      "GET /version": { version: "0.11.2" },
      "GET /v1/models": { object: "list", data: [{ id: "Qwen/Qwen3-8B", object: "model", created: t, owned_by: "vllm", root: "Qwen/Qwen3-8B", parent: null, max_model_len: 32768, permission: [] }] },
    },
    streams: {
      text: wrap({ id: "chatcmpl-b1f0", object: "chat.completion.chunk", created: t, model: "Qwen/Qwen3-8B" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "" }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { reasoning_content: "Three words" }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { content: "Greetings" }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { content: ", dear friend" }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { content: "" }, logprobs: null, finish_reason: "stop", stop_reason: null }], usage: null },
        { choices: [], usage: { prompt_tokens: 18, total_tokens: 47, completion_tokens: 29, prompt_tokens_details: null } },
      ]),
      tools: wrap({ id: "chatcmpl-b2a1", object: "chat.completion.chunk", created: t, model: "Qwen/Qwen3-8B" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "" }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { tool_calls: [{ id: "chatcmpl-tool-5c1e", type: "function", index: 0, function: { name: "get_weather" } }] }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city": ' } }] }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { content: "" }, logprobs: null, finish_reason: "tool_calls", stop_reason: null }], usage: null },
        { choices: [], usage: { prompt_tokens: 170, total_tokens: 191, completion_tokens: 21, prompt_tokens_details: { cached_tokens: 160 } } },
      ]),
      json: wrap({ id: "chatcmpl-b3c2", object: "chat.completion.chunk", created: t, model: "Qwen/Qwen3-8B" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "" }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { content: '{"colour": "blue"}' }, logprobs: null, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { content: "" }, logprobs: null, finish_reason: "stop", stop_reason: null }], usage: null },
        { choices: [], usage: { prompt_tokens: 29, total_tokens: 37, completion_tokens: 8 } },
      ]),
    },
  },
  sglang: {
    kind: "sglang",
    version: "0.5.6",
    models: ["Qwen/Qwen3-8B"],
    probe: {
      "GET /get_server_info": { model_path: "Qwen/Qwen3-8B", tokenizer_path: "Qwen/Qwen3-8B", version: "0.5.6", max_running_requests: 48, context_length: 32768 },
      "GET /v1/models": { object: "list", data: [{ id: "Qwen/Qwen3-8B", object: "model", created: t, owned_by: "sglang", root: "Qwen/Qwen3-8B", max_model_len: 32768 }] },
    },
    streams: {
      text: wrap({ id: "6f1d2c", object: "chat.completion.chunk", created: t, model: "Qwen/Qwen3-8B" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "", reasoning_content: null, tool_calls: null }, logprobs: null, finish_reason: null, matched_stop: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: null, reasoning_content: "Short", tool_calls: null }, logprobs: null, finish_reason: null, matched_stop: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: "Hello", reasoning_content: null, tool_calls: null }, logprobs: null, finish_reason: null, matched_stop: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: " world again", reasoning_content: null, tool_calls: null }, logprobs: null, finish_reason: null, matched_stop: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: null, reasoning_content: null, tool_calls: null }, logprobs: null, finish_reason: "stop", matched_stop: 151645 }], usage: null },
        { choices: [], usage: { prompt_tokens: 18, total_tokens: 40, completion_tokens: 22, prompt_tokens_details: null } },
      ]),
      tools: wrap({ id: "7a2e3d", object: "chat.completion.chunk", created: t, model: "Qwen/Qwen3-8B" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: "", tool_calls: null }, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: null, tool_calls: [{ id: "call_9b5d", index: 0, type: "function", function: { name: "get_weather", arguments: "" } }] }, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: null, tool_calls: [{ index: 0, function: { name: null, arguments: '{"city": "Paris"}' } }] }, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: null, tool_calls: null }, finish_reason: "tool_calls", matched_stop: null }], usage: null },
        { choices: [], usage: { prompt_tokens: 168, total_tokens: 189, completion_tokens: 21 } },
      ]),
      json: wrap({ id: "8b3f4e", object: "chat.completion.chunk", created: t, model: "Qwen/Qwen3-8B" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: '{"colour":"blue"}' }, finish_reason: null }], usage: null },
        { choices: [{ index: 0, delta: { role: null, content: null }, finish_reason: "stop", matched_stop: 151645 }], usage: null },
        { choices: [], usage: { prompt_tokens: 29, total_tokens: 36, completion_tokens: 7 } },
      ]),
    },
  },
  lmstudio: {
    kind: "lmstudio",
    version: null,
    models: ["qwen/qwen3-8b"],
    probe: {
      "GET /api/v0/models": {
        object: "list",
        data: [
          { id: "qwen/qwen3-8b", object: "model", type: "llm", publisher: "qwen", arch: "qwen3", compatibility_type: "gguf", quantization: "Q4_K_M", state: "loaded", max_context_length: 40960, loaded_context_length: 8192, capabilities: ["tool_use"] },
          { id: "text-embedding-nomic-embed-text-v1.5", object: "model", type: "embeddings", publisher: "nomic-ai", arch: "nomic-bert", compatibility_type: "gguf", quantization: "Q4_K_M", state: "not-loaded", max_context_length: 2048 },
        ],
      },
      "GET /v1/models": { object: "list", data: [{ id: "qwen/qwen3-8b", object: "model", owned_by: "organization_owner" }] },
    },
    streams: {
      text: wrap({ id: "chatcmpl-lms1", object: "chat.completion.chunk", created: t, model: "qwen/qwen3-8b", system_fingerprint: "qwen/qwen3-8b" }, [
        { choices: [{ index: 0, delta: { role: "assistant", reasoning: "Three words" }, logprobs: null, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: "Hi from LM" }, logprobs: null, finish_reason: null }] },
        { choices: [{ index: 0, delta: { role: "assistant", content: " Studio" }, logprobs: null, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, logprobs: null, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 16, completion_tokens: 20, total_tokens: 36 } },
      ]),
      tools: wrap({ id: "chatcmpl-lms2", object: "chat.completion.chunk", created: t, model: "qwen/qwen3-8b" }, [
        { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "614728301", type: "function", function: { name: "get_weather", arguments: "" } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, type: "function", function: { arguments: '{"city":"Paris"}' } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 150, completion_tokens: 18, total_tokens: 168 } },
      ]),
      json: wrap({ id: "chatcmpl-lms3", object: "chat.completion.chunk", created: t, model: "qwen/qwen3-8b" }, [
        { choices: [{ index: 0, delta: { role: "assistant", content: '{"colour": "blue"}' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 28, completion_tokens: 8, total_tokens: 36 } },
      ]),
    },
  },
  mlx: {
    kind: "mlx",
    version: null,
    models: ["mlx-community/Qwen3-8B-4bit"],
    probe: {
      "GET /v1/models": { object: "list", data: [{ id: "mlx-community/Qwen3-8B-4bit", object: "model", created: t }] },
    },
    streams: {
      text: wrap({ id: "chatcmpl-0f5c", system_fingerprint: "0.29.1-0.30.0-macOS", object: "chat.completion.chunk", model: "mlx-community/Qwen3-8B-4bit", created: t }, [
        { choices: [{ index: 0, logprobs: { token_logprobs: [], top_logprobs: [], tokens: null }, finish_reason: null, delta: { role: "assistant", content: "<think>\nThree words.\n</think>\n\n" } }] },
        { choices: [{ index: 0, logprobs: { token_logprobs: [], top_logprobs: [], tokens: null }, finish_reason: null, delta: { role: "assistant", content: "Hello from MLX" } }] },
        { choices: [{ index: 0, logprobs: { token_logprobs: [], top_logprobs: [], tokens: null }, finish_reason: "stop", delta: { role: "assistant", content: "" } }] },
        { choices: [], usage: { prompt_tokens: 17, completion_tokens: 15, total_tokens: 32 } },
      ]),
      tools: wrap({ id: "chatcmpl-1a6d", object: "chat.completion.chunk", model: "mlx-community/Qwen3-8B-4bit", created: t }, [
        { choices: [{ index: 0, finish_reason: null, delta: { role: "assistant", content: "" } }] },
        { choices: [{ index: 0, finish_reason: "tool_calls", delta: { role: "assistant", content: "", tool_calls: [{ index: 0, id: "c5f0", type: "function", function: { name: "get_weather", arguments: '{"city": "Paris"}' } }] } }] },
        { choices: [], usage: { prompt_tokens: 149, completion_tokens: 22, total_tokens: 171 } },
      ]),
      json: wrap({ id: "chatcmpl-2b7e", object: "chat.completion.chunk", model: "mlx-community/Qwen3-8B-4bit", created: t }, [
        { choices: [{ index: 0, finish_reason: null, delta: { role: "assistant", content: '{"colour": "blue"}' } }] },
        { choices: [{ index: 0, finish_reason: "stop", delta: { role: "assistant", content: "" } }] },
        { choices: [], usage: { prompt_tokens: 27, completion_tokens: 9, total_tokens: 36 } },
      ]),
    },
  },
};

/** A fetch that answers from a fixture: probe endpoints, then `/v1/chat/completions` as SSE of the chosen stream. */
export function fixtureFetch(f: EngineFixture, scenario: () => keyof EngineFixture["streams"], sent: Record<string, unknown>[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    if (key === "POST /v1/chat/completions") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      if (!f.models.includes(String(body.model))) return new Response(JSON.stringify({ error: { message: `model "${String(body.model)}" not found` } }), { status: 404 });
      const sse = f.streams[scenario()].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (key in f.probe) return Response.json(f.probe[key]);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}
