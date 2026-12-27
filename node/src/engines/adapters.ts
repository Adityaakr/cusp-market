/**
 * Engine adapters. Streaming is the same for every engine (the standard chat-completions `/v1/chat/completions`, `stream_options.include_usage`);
 * what differs is how each one is recognised, what it says about its models and version, and its quirks.
 */
import { sseData } from "./sse";
import { EngineError, type EngineKind, type EngineModelInfo, type EngineProbe, type Fetch, type StreamItem } from "./types";

const trim = (u: string) => u.replace(/\/+$/, "");

async function getJson(f: Fetch, url: string, ms = 2500): Promise<unknown | null> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(ms), headers: { accept: "application/json" } });
    if (!r.ok) return null;
    return (await r.json()) as unknown;
  } catch {
    return null;
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : null);
const isRepo = (s: string | null) => (s && /^[\w.-]+\/[\w.-]+$/.test(s) ? s : null);

async function openaiModels(f: Fetch, url: string): Promise<Obj[] | null> {
  const j = obj(await getJson(f, `${trim(url)}/v1/models`));
  return Array.isArray(j?.data) ? (j!.data as unknown[]).map(obj).filter((x): x is Obj => !!x) : null;
}

export async function probeLlamaCpp(f: Fetch, url: string): Promise<EngineProbe | null> {
  const props = obj(await getJson(f, `${trim(url)}/props`));
  if (!props || typeof props.build_info !== "string") return null;
  const data = (await openaiModels(f, url)) ?? [];
  const gen = obj(props.default_generation_settings);
  const caps = obj(props.chat_template_caps);
  const path = str(props.model_path);
  const models: EngineModelInfo[] = (data.length ? data : [{ id: str(props.model_alias) ?? path ?? "default" }]).map((m) => ({
    name: String(m.id),
    path,
    repo: null,
    contextLength: int(obj(m.meta)?.n_ctx) ?? int(gen?.n_ctx),
    quantization: str(obj(m.meta)?.ftype) ?? str(props.model_ftype),
    supportsTools: caps ? caps.supports_tools === true : null,
  }));
  return { kind: "llama.cpp", url: trim(url), version: props.build_info, models, slots: int(props.total_slots) };
}

export async function probeOllama(f: Fetch, url: string): Promise<EngineProbe | null> {
  const v = obj(await getJson(f, `${trim(url)}/api/version`));
  if (!v || typeof v.version !== "string") return null;
  const tags = obj(await getJson(f, `${trim(url)}/api/tags`));
  const list = Array.isArray(tags?.models) ? (tags!.models as unknown[]).map(obj).filter((x): x is Obj => !!x) : [];
  const models: EngineModelInfo[] = [];
  for (const m of list) {
    const name = str(m.name) ?? str(m.model);
    if (!name) continue;
    // A model that runs in Ollama's cloud (glm-5.2:cloud, gpt-oss:120b-cloud) is not on this machine: never served.
    if (m.remote_host || m.remote_model || /:(?:[^:/]*-)?cloud$/i.test(name)) continue;
    const show = obj(await postJson(f, `${trim(url)}/api/show`, { model: name }));
    const info = obj(show?.model_info);
    const ctxKey = info ? Object.keys(info).find((k) => k.endsWith(".context_length")) : undefined;
    const caps = Array.isArray(show?.capabilities) ? (show!.capabilities as unknown[]) : null;
    models.push({
      name,
      path: null,
      repo: hfFromOllamaName(name),
      contextLength: ctxKey ? int(info![ctxKey]) : null,
      quantization: str(obj(m.details)?.quantization_level),
      supportsTools: caps ? caps.includes("tools") : null,
    });
  }
  return { kind: "ollama", url: trim(url), version: v.version, models, slots: int(Number(process.env.OLLAMA_NUM_PARALLEL)) };
}

/** Ollama pulls Hugging Face GGUFs as `hf.co/<org>/<repo>:<quant>`; those names carry their repo. */
export function hfFromOllamaName(name: string): string | null {
  const m = /^(?:hf\.co|huggingface\.co)\/([\w.-]+\/[\w.-]+)(?::.+)?$/.exec(name);
  return m ? m[1]! : null;
}

async function postJson(f: Fetch, url: string, body: unknown): Promise<unknown | null> {
  try {
    const r = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(2500) });
    return r.ok ? ((await r.json()) as unknown) : null;
  } catch {
    return null;
  }
}

export async function probeVllm(f: Fetch, url: string): Promise<EngineProbe | null> {
  const v = obj(await getJson(f, `${trim(url)}/version`));
  const data = await openaiModels(f, url);
  if (!v || typeof v.version !== "string" || !data || !data.some((m) => m.owned_by === "vllm")) return null;
  const models = data.map((m) => ({ name: String(m.id), path: null, repo: isRepo(str(m.root)) ?? isRepo(String(m.id)), contextLength: int(m.max_model_len), quantization: null, supportsTools: null }));
  return { kind: "vllm" as const, url: trim(url), version: v.version, models, slots: null };
}

export async function probeSglang(f: Fetch, url: string): Promise<EngineProbe | null> {
  const info = obj(await getJson(f, `${trim(url)}/get_server_info`));
  if (!info || (typeof info.version !== "string" && typeof info.model_path !== "string")) return null;
  const data = (await openaiModels(f, url)) ?? [];
  const modelPath = str(info.model_path);
  const models = (data.length ? data : [{ id: modelPath ?? "default" }]).map((m) => ({
    name: String(m.id),
    path: modelPath && modelPath.startsWith("/") ? modelPath : null,
    repo: isRepo(modelPath) ?? isRepo(String(m.id)),
    contextLength: int(m.max_model_len) ?? int(info.context_length),
    quantization: str(info.quantization),
    supportsTools: null,
  }));
  return { kind: "sglang", url: trim(url), version: str(info.version), models, slots: int(info.max_running_requests) };
}

export async function probeLmStudio(f: Fetch, url: string): Promise<EngineProbe | null> {
  const j = obj(await getJson(f, `${trim(url)}/api/v0/models`));
  if (!j || !Array.isArray(j.data)) return null;
  const models = (j.data as unknown[])
    .map(obj)
    .filter((m): m is Obj => !!m && (m.type === "llm" || m.type === "vlm"))
    .map((m) => ({
      name: String(m.id),
      path: null,
      repo: isRepo(String(m.id)),
      contextLength: int(m.loaded_context_length) ?? int(m.max_context_length),
      quantization: str(m.quantization),
      supportsTools: Array.isArray(m.capabilities) ? (m.capabilities as unknown[]).includes("tool_use") : null,
    }));
  return { kind: "lmstudio", url: trim(url), version: null, models, slots: null };
}

/** `mlx_lm.server` and anything else that answers `/v1/models`. */
export async function probeOpenAi(f: Fetch, url: string, kind: EngineKind = "openai-compatible"): Promise<EngineProbe | null> {
  const data = await openaiModels(f, url);
  if (!data) return null;
  const models = data.map((m) => ({ name: String(m.id), path: null, repo: isRepo(String(m.id)), contextLength: int(m.max_model_len) ?? int(m.context_length), quantization: null, supportsTools: null }));
  return { kind, url: trim(url), version: null, models, slots: null };
}

const PROBES: Record<EngineKind, (f: Fetch, url: string) => Promise<EngineProbe | null>> = {
  "llama.cpp": probeLlamaCpp,
  ollama: probeOllama,
  vllm: probeVllm,
  sglang: probeSglang,
  lmstudio: probeLmStudio,
  mlx: (f, u) => probeOpenAi(f, u, "mlx"),
  "openai-compatible": probeOpenAi,
};

/** Identify the engine at `url`: a named kind is probed as that kind; otherwise the most specific probe wins. */
export async function probeEngine(url: string, kind?: EngineKind, f: Fetch = fetch): Promise<EngineProbe | null> {
  if (kind) return PROBES[kind](f, url);
  for (const k of ["ollama", "llama.cpp", "vllm", "sglang", "lmstudio"] as const) {
    const p = await PROBES[k](f, url);
    if (p) return p;
  }
  return probeOpenAi(f, url);
}

/**
 * The body the engine receives: the gateway's body with the engine's model name, explicit streaming with usage, and
 * unset (null) fields dropped, because some engines reject `"stop": null` or `"tools": null`.
 */
/**
 * Whether every message is plain text. An image, audio or file part can carry a URL that the engine would fetch from
 * inside the operator's network, so the node refuses them itself and does not rely on the gateway's check.
 */
export function textOnly(body: Record<string, unknown>): boolean {
  if (!Array.isArray(body.messages)) return body.messages === undefined;
  return body.messages.every((m) => {
    const c = obj(m)?.content;
    return c === undefined || c === null || typeof c === "string" || (Array.isArray(c) && c.every((p) => obj(p)?.type === "text" && typeof obj(p)?.text === "string"));
  });
}

export function engineBody(body: Record<string, unknown>, engineModel: string, kind: EngineKind): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (v !== null && v !== undefined) out[k] = v;
  out.model = engineModel;
  out.stream = true;
  out.stream_options = { include_usage: true };
  if (kind === "ollama" && out.max_tokens === undefined && out.max_completion_tokens !== undefined) out.max_tokens = out.max_completion_tokens;
  return out;
}

/** Stream one chat completion from the engine. Throws EngineError before the first chunk when the engine refuses. */
export async function* streamChat(url: string, body: Record<string, unknown>, signal: AbortSignal, f: Fetch = fetch): AsyncGenerator<StreamItem> {
  let res: Response;
  try {
    res = await f(`${trim(url)}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new EngineError(`engine unreachable: ${(e as Error).message}`, 502, "engine_unreachable", true);
  }
  if (!res.ok || !res.body) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    const status = res.status;
    // 404 means this engine has no such model loaded (a node problem): another node may serve it.
    if (status === 404) throw new EngineError(`engine has no such model: ${text}`, 503, "model_not_loaded", true);
    // Other 4xx are about the request (context too long, bad tool schema): another node would refuse it too.
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) throw new EngineError(`engine refused: HTTP ${status} ${text}`, 400, "engine_bad_request", false);
    throw new EngineError(`engine error: HTTP ${status} ${text}`, status === 429 ? 503 : 502, status === 429 ? "engine_busy" : "engine_error", true);
  }
  for await (const raw of sseData(res.body)) {
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (chunk.error) {
      const e = obj(chunk.error);
      throw new EngineError(`engine stream error: ${str(e?.message) ?? JSON.stringify(chunk.error).slice(0, 200)}`, 502, "engine_stream_error", false);
    }
    yield { raw, chunk };
  }
}

/**
 * Keep a model in memory for `ms` (gateway `warm` frame). Ollama unloads idle models and reloads them on the next
 * request, so an empty generate with `keep_alive` loads it now; the other engines hold their model for as long as
 * they run. Best effort: a failure only means the next request may wait for the load.
 */
export async function keepModelLoaded(url: string, kind: EngineKind, engineModel: string, ms: number, f: Fetch = fetch): Promise<boolean> {
  if (kind !== "ollama" || !(ms > 0)) return false;
  const secs = Math.min(3600, Math.ceil(ms / 1000));
  try {
    const r = await f(`${trim(url)}/api/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: engineModel, keep_alive: `${secs}s`, stream: false }), signal: AbortSignal.timeout(300_000) });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}
