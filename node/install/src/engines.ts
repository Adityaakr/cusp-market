/**
 * Is an inference engine already running here? A quick look at each engine's default port, so quickstart can reuse
 * what the operator already has before offering to install Ollama. `cusp-node init` does the full detection and
 * model mapping; this only answers "is there something to point it at".
 */
import { isRemoteModel } from "./remote";

export interface FoundEngine {
  engine: "ollama" | "llama.cpp" | "lmstudio" | "vllm" | "sglang" | "openai";
  /** Base URL of the engine's chat-completions API, without `/v1`. */
  url: string;
  version: string | null;
  models: string[];
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

async function getJson(fetchFn: Fetch, url: string, ms = 1_500): Promise<unknown | null> {
  try {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function openaiModels(fetchFn: Fetch, base: string): Promise<string[] | null> {
  const j = (await getJson(fetchFn, `${base}/v1/models`)) as { data?: { id?: string }[] } | null;
  if (!j || !Array.isArray(j.data)) return null;
  return j.data.map((m) => String(m.id ?? "")).filter(Boolean);
}

/** Ports in the order quickstart prefers them. */
const CANDIDATES: { engine: FoundEngine["engine"]; port: number }[] = [
  { engine: "vllm", port: 8000 },
  { engine: "sglang", port: 30000 },
  { engine: "ollama", port: 11434 },
  { engine: "llama.cpp", port: 8080 },
  { engine: "lmstudio", port: 1234 },
];

export async function probeEngine(fetchFn: Fetch, engine: FoundEngine["engine"], url: string): Promise<FoundEngine | null> {
  const base = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (engine === "ollama") {
    const v = (await getJson(fetchFn, `${base}/api/version`)) as { version?: string } | null;
    if (!v) return null;
    const tags = (await getJson(fetchFn, `${base}/api/tags`)) as { models?: { name?: string; remote_host?: string; remote_model?: string }[] } | null;
    // Models that run in Ollama's cloud are not on this machine: never listed (isRemoteModel).
    return { engine, url: base, version: v.version ?? null, models: (tags?.models ?? []).filter((m) => !isRemoteModel(String(m.name ?? ""), m)).map((m) => String(m.name ?? "")).filter(Boolean) };
  }
  const models = await openaiModels(fetchFn, base);
  if (!models) return null;
  let version: string | null = null;
  if (engine === "vllm") version = ((await getJson(fetchFn, `${base}/version`)) as { version?: string } | null)?.version ?? null;
  if (engine === "llama.cpp") {
    // llama-server answers /props; anything else on :8080 (mlx_lm.server, a proxy) is a generic chat-completions engine.
    const props = (await getJson(fetchFn, `${base}/props`)) as { build_info?: string } | null;
    if (!props) return { engine: "openai", url: base, version: null, models };
    version = props.build_info ?? null;
  }
  return { engine, url: base, version, models };
}

export async function findEngines(fetchFn: Fetch = fetch, host = "127.0.0.1"): Promise<FoundEngine[]> {
  const hits = await Promise.all(CANDIDATES.map((c) => probeEngine(fetchFn, c.engine, `http://${host}:${c.port}`)));
  return hits.filter((h): h is FoundEngine => h !== null);
}

/** What kind of engine answers at a URL the operator gave: Ollama, llama-server or vLLM by their own APIs, else generic. */
export async function identifyEngine(fetchFn: Fetch, url: string): Promise<FoundEngine | null> {
  for (const kind of ["ollama", "llama.cpp", "vllm"] as const) {
    const hit = await probeEngine(fetchFn, kind, url);
    if (hit && (kind !== "vllm" || hit.version)) return hit;
  }
  const generic = await probeEngine(fetchFn, "openai", url);
  return generic;
}
