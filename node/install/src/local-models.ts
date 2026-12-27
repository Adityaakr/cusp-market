/**
 * Models already on this machine, found before quickstart offers a download.
 *
 * Read-only and quick: it asks running engines for their model lists (Ollama /api/tags, LM Studio /api/v0/models, the
 * chat-completions /v1/models of vLLM, SGLang and llama-server) and reads directory listings and small metadata files
 * (Ollama's manifests and config blobs, the Hugging Face cache, LM Studio's model folders, ~/models). It never starts
 * an engine, never loads a model and never reads weights.
 *
 * Each model is matched to a catalogue model by family and size (Qwen3 8B, gpt-oss 20B, ...) and keeps the
 * quantization it really has. It is servable only when that quantization is one of the catalogue's builds for the
 * way it would be served (a GGUF quant for Ollama, LM Studio and llama.cpp, the full-precision repo for vLLM and
 * SGLang). Any other chat model is `publishable`: the provider can serve it under its own name (publish.ts). Servable is
 * not admitted: the node still passes admission (canaries, token counts) before buyers' traffic is routed to it.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import type { Fetch, FoundEngine } from "./engines";
import type { Hardware } from "./hardware";
import { CATALOG, type CatalogModel } from "./models";
import { isRemoteModel } from "./remote";

export type LocalSource = "ollama" | "lmstudio" | "vllm" | "sglang" | "llama.cpp" | "openai" | "gguf" | "mlx" | "hf";

export interface LocalModel {
  /** Where it was found: an engine that serves it, or files on disk (gguf, mlx). */
  source: LocalSource;
  /** The engine's model name, or the file or repo name on disk. */
  name: string;
  /** Weights file or folder on disk, when known. */
  path: string | null;
  /** Engine base URL (without /v1) when an engine serves it now. */
  url: string | null;
  /** The quantization this copy really has (Q4_K_M, BF16, MXFP4, 4bit), or null when unknown. */
  quantization: string | null;
  sizeGiB: number | null;
  /** Catalogue model with the same family and size, or null. */
  model: { id: string; label: string } | null;
  /** True when this exact build is the one the catalogue pins (same repo or Ollama name and quantization). */
  exact: boolean;
  /** True when quickstart can serve it as it is: matched, an accepted quantization, and an engine that serves it. */
  servable: boolean;
  /** True when it is not a catalogue build but can be served as a community model (`cusp-node models publish`). */
  publishable: boolean;
  /** Fits the memory a model can use on this machine (null when the size is unknown). */
  fits: boolean | null;
  /** One line for the operator: why it is or is not servable, and how to serve it. */
  note: string;
}

export interface DetectOptions {
  fetch?: Fetch;
  home?: string;
  /** Running engines, from findEngines() (so the ports are asked once). */
  engines?: FoundEngine[];
  hardware?: Hardware | null;
  env?: NodeJS.ProcessEnv;
  /** Per-call budget for each engine API request, in ms. */
  timeoutMs?: number;
}

/** Consecutive name tokens that identify each catalogue model. Other models (Qwen3-VL, Qwen3-Coder) do not match. */
const FAMILY: Record<string, string[][]> = {
  "qwen/qwen3-8b": [["qwen3", "8b"]],
  "qwen/qwen3-4b": [["qwen3", "4b"]],
  "openai/gpt-oss-20b": [["gpt", "oss", "20b"]],
  "google/gemma-4-26b-a4b-it": [
    ["gemma", "4", "26b", "a4b"],
    ["gemma4", "26b", "a4b"],
  ],
};

const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/^hf\.co\//, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

function hasRun(hay: string[], seq: string[]): boolean {
  for (let i = 0; i + seq.length <= hay.length; i++) if (seq.every((t, k) => hay[i + k] === t)) return true;
  return false;
}

/** The catalogue model with the same family and size as a local name, if any. */
export function familyOf(name: string): CatalogModel | null {
  const t = tokens(name);
  return CATALOG.find((m) => (FAMILY[m.id] ?? []).some((seq) => hasRun(t, seq))) ?? null;
}

/** A quantization label in a name: GGUF (Q4_K_M, IQ3_XS, BF16, F16, MXFP4) or MLX (4bit, 8bit). */
export function quantOf(name: string | null | undefined): string | null {
  const s = name ?? "";
  const g = /(?:^|[-_.:\s/])(I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|FP16|MXFP4)(?=$|[-_.\s/])/i.exec(s);
  if (g) return g[1]!.toUpperCase().replace(/^FP16$/, "F16");
  const b = /(?:^|[-_.:\s/])(\d)[-_]?bit(?=$|[-_.\s/])/i.exec(s);
  return b ? `${b[1]}bit` : null;
}

/** The quantization of the catalogue's GGUF build (`hf.co/…:Q4_K_M` → Q4_K_M). */
function ggufQuant(m: CatalogModel): string | null {
  return m.ollama ? quantOf(m.ollama.pull.split(":").pop()!) : null;
}

/** True when a GGUF copy of this catalogue model has the quantization of the catalogue's GGUF build. */
export function ggufAccepted(id: string, quantization: string | null): boolean {
  const m = CATALOG.find((x) => x.id === id);
  return !!m && !!quantization && quantization.toUpperCase() === ggufQuant(m);
}

const GiB = 1024 ** 3;
const round1 = (n: number) => Math.round(n * 10) / 10;

async function getJson(fetchFn: Fetch, url: string, ms: number): Promise<unknown | null> {
  try {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(ms) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function dir(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

const PART = /-(\d{5})-of-(\d{5})\.gguf$/i;
/** Part 2 and up of a split GGUF: the model is listed once, by its first part. */
const laterPart = (file: string) => (PART.exec(file)?.[1] ?? "00001") !== "00001";

/** Every file of a GGUF model: the file itself, or all parts of a split one, in order. */
export function ggufParts(path: string): string[] {
  const m = PART.exec(path);
  if (!m) return [path];
  return Array.from({ length: Number(m[2]) }, (_, i) => path.replace(PART, `-${String(i + 1).padStart(5, "0")}-of-${m[2]}.gguf`));
}

async function ggufBytes(path: string): Promise<number | null> {
  const sizes = await Promise.all(ggufParts(path).map(sizeOf));
  return sizes.includes(null) ? null : sizes.reduce((a: number, b) => a + b!, 0);
}

interface Raw {
  source: LocalSource;
  name: string;
  path: string | null;
  url: string | null;
  quantization: string | null;
  bytes: number | null;
  /** Hugging Face repo, when the copy came from one (HF cache, hf.co/ Ollama names, LM Studio folders). */
  repo: string | null;
}

/** Ollama's own list (running), else its manifests on disk: `<root>/manifests/<host>/<ns>/<repo>/<tag>`. */
async function ollamaModels(o: Required<Pick<DetectOptions, "fetch" | "home" | "env" | "timeoutMs">>, running: FoundEngine | undefined): Promise<Raw[]> {
  if (running) {
    const tags = (await getJson(o.fetch, `${running.url}/api/tags`, o.timeoutMs)) as { models?: { name?: string; size?: number; details?: { quantization_level?: string }; remote_host?: string; remote_model?: string }[] } | null;
    const list = tags?.models ?? running.models.map((name) => ({ name }));
    return list
      // A model that runs in Ollama's cloud is not on this machine (isRemoteModel).
      .filter((m) => m.name && !isRemoteModel(String(m.name), m as { remote_host?: unknown; remote_model?: unknown }))
      .map((m) => {
        const name = String(m.name);
        const q = ("details" in m ? m.details?.quantization_level : undefined) ?? quantOf(name);
        return { source: "ollama", name, path: null, url: running.url, quantization: q ? q.toUpperCase() : null, bytes: "size" in m && typeof m.size === "number" ? m.size : null, repo: hfRepoOfOllama(name) };
      });
  }
  const root = o.env.OLLAMA_MODELS || join(o.home, ".ollama", "models");
  const out: Raw[] = [];
  const manifests = join(root, "manifests");
  for (const host of await dir(manifests))
    for (const ns of await dir(join(manifests, host)))
      for (const repo of await dir(join(manifests, host, ns)))
        for (const tag of await dir(join(manifests, host, ns, repo))) {
          const name = host === "registry.ollama.ai" ? `${ns === "library" ? "" : `${ns}/`}${repo}:${tag}` : `${host}/${ns}/${repo}:${tag}`;
          if (isRemoteModel(name)) continue;
          let quant: string | null = quantOf(tag);
          let bytes: number | null = null;
          try {
            const man = JSON.parse(await readFile(join(manifests, host, ns, repo, tag), "utf8")) as { config?: { digest?: string }; layers?: { mediaType?: string; size?: number }[] };
            bytes = (man.layers ?? []).filter((l) => l.mediaType?.endsWith(".model")).reduce((a, l) => a + (l.size ?? 0), 0) || null;
            const digest = man.config?.digest?.replace(":", "-");
            if (digest) {
              const cfg = JSON.parse(await readFile(join(root, "blobs", digest), "utf8")) as { file_type?: string };
              if (cfg.file_type) quant = cfg.file_type.toUpperCase();
            }
          } catch {
            /* an unreadable manifest still lists the model, with what its name says */
          }
          out.push({ source: "ollama", name, path: null, url: null, quantization: quant, bytes, repo: hfRepoOfOllama(name) });
        }
  return out;
}

function hfRepoOfOllama(name: string): string | null {
  const m = /^hf\.co\/([^/:]+\/[^/:]+)/i.exec(name);
  return m ? m[1]! : null;
}

/** LM Studio: its server's list when it runs, else the GGUF files under its model folders (<publisher>/<repo>/<file>). */
async function lmstudioModels(o: Required<Pick<DetectOptions, "fetch" | "home" | "timeoutMs">>, running: FoundEngine | undefined): Promise<Raw[]> {
  if (running) {
    const j = (await getJson(o.fetch, `${running.url}/api/v0/models`, o.timeoutMs)) as { data?: { id?: string; type?: string; publisher?: string; quantization?: string }[] } | null;
    const list = j?.data?.filter((m) => m.id && (m.type ?? "llm") !== "embeddings") ?? running.models.map((id) => ({ id, publisher: undefined, quantization: undefined }));
    return list.map((m) => ({ source: "lmstudio", name: String(m.id), path: null, url: running.url, quantization: (m.quantization ?? quantOf(m.id))?.toUpperCase() ?? null, bytes: null, repo: null }));
  }
  const out: Raw[] = [];
  for (const root of [join(o.home, ".lmstudio", "models"), join(o.home, ".cache", "lm-studio", "models")])
    for (const pub of await dir(root))
      for (const repo of await dir(join(root, pub)))
        for (const f of await dir(join(root, pub, repo)))
          if (/\.gguf$/i.test(f) && !/mmproj/i.test(f) && !laterPart(f)) {
            const path = join(root, pub, repo, f);
            out.push({ source: "lmstudio", name: `${pub}/${repo}/${f}`, path, url: null, quantization: quantOf(f), bytes: await ggufBytes(path), repo: `${pub}/${repo}` });
          }
  return out;
}

/** The Hugging Face cache: GGUF files in any repo, and MLX repos (mlx-community and others with an MLX name). */
async function hfCacheModels(o: Required<Pick<DetectOptions, "home" | "env">>): Promise<Raw[]> {
  const hub = o.env.HF_HUB_CACHE || (o.env.HF_HOME ? join(o.env.HF_HOME, "hub") : join(o.home, ".cache", "huggingface", "hub"));
  const out: Raw[] = [];
  for (const d of await dir(hub)) {
    if (!d.startsWith("models--")) continue;
    const repo = d.slice("models--".length).replace("--", "/");
    const snaps = join(hub, d, "snapshots");
    const revs = await dir(snaps);
    // The snapshot `main` points to, else any: an older download may still be there.
    const main = (await readFile(join(hub, d, "refs", "main"), "utf8").catch(() => "")).trim();
    const rev = revs.includes(main) ? main : revs[0];
    if (!rev) continue;
    const files = await dir(join(snaps, rev));
    const ggufs = files.filter((f) => /\.gguf$/i.test(f) && !/mmproj/i.test(f) && !laterPart(f));
    for (const f of ggufs) {
      const path = join(snaps, rev, f);
      out.push({ source: "gguf", name: `${repo}/${f}`, path, url: null, quantization: quantOf(f), bytes: await ggufBytes(path), repo });
    }
    if (ggufs.length || !files.some((f) => f.endsWith(".safetensors"))) continue;
    const mlx = /^mlx-community\//i.test(repo) || /mlx/i.test(repo);
    // Full-precision repos: chat models only (an embedding or image model has another architecture).
    if (mlx || /ForCausalLM|ForConditionalGeneration/.test(await readFile(join(snaps, rev, "config.json"), "utf8").catch(() => ""))) {
      let bytes = 0;
      for (const f of files.filter((x) => x.endsWith(".safetensors"))) bytes += (await sizeOf(join(snaps, rev, f))) ?? 0;
      out.push({ source: mlx ? "mlx" : "hf", name: repo, path: join(snaps, rev), url: null, quantization: quantOf(repo) ?? (mlx ? "MLX" : null), bytes: bytes || null, repo });
    }
  }
  return out;
}

/** Loose GGUF files in the usual folders, two levels deep. A folder this user may not read counts as empty. */
async function looseGgufs(o: Required<Pick<DetectOptions, "home">>): Promise<Raw[]> {
  const out: Raw[] = [];
  // On a case-insensitive disk (macOS) ~/models and ~/Models are one folder: scan each real folder once.
  const roots = new Set<string>();
  for (const p of ["models", "Models", ".models", "llama.cpp/models", "llms", "Downloads", "jan/models", ".cache/llama.cpp", "Library/Caches/llama.cpp", "Library/Application Support/nomic.ai/GPT4All"]) {
    const real = await realpath(join(o.home, p)).catch(() => null);
    if (real) roots.add(real);
  }
  for (const root of roots) {
    for (const e of await dir(root)) {
      const p = join(root, e);
      const names = /\.gguf$/i.test(e) ? [p] : (await dir(p)).filter((f) => /\.gguf$/i.test(f)).map((f) => join(p, f));
      for (const path of names) {
        if (/mmproj/i.test(path) || laterPart(path)) continue;
        out.push({ source: "gguf", name: basename(path), path, url: null, quantization: quantOf(basename(path)), bytes: await ggufBytes(path), repo: null });
      }
    }
  }
  return out;
}

function needGiB(m: CatalogModel, raw: Raw): number | null {
  const q = raw.quantization;
  if (m.ollama && q && q === ggufQuant(m)) return m.ollama.needGiB;
  if (raw.bytes) return round1((raw.bytes / GiB) * 1.25 + 1);
  return null;
}

/** Models that do not chat: embeddings, rerankers, speech, image encoders. */
const NOT_CHAT = /(?:^|[^a-z])(?:embed(?:ding|dings|der)?|rerank(?:er)?|bge|minilm|whisper|clip|siglip|colbert|bert)(?=$|[^a-z])/i;

/** Decide match, servability and the operator's line for one raw find. */
export function classify(raw: Raw, hw: Hardware | null | undefined): LocalModel {
  const m = decide(raw, hw);
  if (m.servable) return m;
  if (NOT_CHAT.test(raw.name)) return { ...m, note: "not a chat model, so it cannot be served" };
  // Only builds outside the catalogue: a catalogue build on disk is served as itself.
  if (m.model && ggufAccepted(m.model.id, m.quantization) && raw.source !== "mlx") return m;
  return { ...m, publishable: true, note: `${m.note}. Serve it under your own name: cusp-node models publish ${shellWord(raw.path && !raw.url ? raw.path : raw.name)}` };
}

/** An argument as a person would type it: quoted only when it needs to be. */
export const shellWord = (s: string) => (/^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

function decide(raw: Raw, hw: Hardware | null | undefined): LocalModel {
  const m = familyOf(raw.repo ? `${raw.repo} ${raw.name}` : raw.name);
  const sizeGiB = raw.bytes ? round1(raw.bytes / GiB) : null;
  const base: LocalModel = { source: raw.source, name: raw.name, path: raw.path, url: raw.url, quantization: raw.quantization, sizeGiB, model: m ? { id: m.id, label: m.label } : null, exact: false, servable: false, publishable: false, fits: null, note: "" };
  if (!m) return { ...base, fits: hw && raw.bytes ? raw.bytes / GiB + 1 <= hw.modelMemoryMiB / 1024 : null, note: "not a catalogue model" };

  const need = needGiB(m, raw);
  base.fits = hw && need !== null ? need <= hw.modelMemoryMiB / 1024 : null;
  const q = raw.quantization;
  const qLabel = q ?? "unknown quantization";
  const builds = [m.ollama ? `${ggufQuant(m)} GGUF` : null, m.vllm ? `${m.vllm.quantization} (vLLM)` : null].filter(Boolean).join(" and ");

  if (raw.source === "vllm" || raw.source === "sglang") {
    const full = !!m.vllm && raw.name.toLowerCase() === m.vllm.repo.toLowerCase();
    return full
      ? { ...base, quantization: m.vllm!.quantization, exact: true, servable: true, note: `${m.label} ${m.vllm!.quantization}, the catalogue's ${raw.source === "vllm" ? "vLLM" : "SGLang"} build; served as it is` }
      : { ...base, note: `${m.label} as ${raw.name}: the catalogue lists ${m.label} as ${builds}; this build is not one of them` };
  }
  if (raw.source === "mlx") return { ...base, note: `${m.label} ${qLabel} (MLX): the catalogue lists ${m.label} as ${builds}; this build is not one of them` };

  const accepted = !!q && q === ggufQuant(m);
  if (!accepted) return { ...base, note: `${m.label} ${qLabel}: the catalogue lists ${m.label} as ${builds}; this quantization is not one of them` };

  const exact = !!m.ollama && (raw.name.toLowerCase() === m.ollama.pull.toLowerCase() || raw.name.toLowerCase() === `${m.ollama.pull.toLowerCase()}:latest` || (!!raw.repo && raw.repo.toLowerCase() === hfRepoOfOllama(m.ollama.pull)!.toLowerCase()));
  const pinned = exact ? "the catalogue's pinned build" : `the same model and quantization as the catalogue's build (not its pinned file; admission checks it)`;
  if (raw.source === "ollama") return { ...base, exact, servable: true, note: `${m.label} ${q} in Ollama, ${pinned}; no download` };
  if (raw.source === "lmstudio" && raw.url) return { ...base, exact, servable: true, note: `${m.label} ${q} in LM Studio, ${pinned}; no download` };
  if (raw.source === "lmstudio") return { ...base, exact, note: `${m.label} ${q} in LM Studio's folder, ${pinned}; start LM Studio's server (lms server start) and run quickstart again to serve it` };
  if (raw.source === "llama.cpp" || raw.source === "openai") return { ...base, exact, servable: true, note: `${m.label} ${q} served by ${raw.source === "llama.cpp" ? "llama-server" : "the engine"} at ${raw.url}, ${pinned}; no download` };
  return { ...base, exact, note: `${m.label} ${q} on disk, ${pinned}; serve it with \`llama-server -m ${raw.path} --jinja --port 8080\`, then run quickstart --engine http://127.0.0.1:8080` };
}

/** Every model already on this machine, servable ones first (exact builds, then those that fit, then by name). */
export async function detectLocalModels(opts: DetectOptions = {}): Promise<LocalModel[]> {
  const o = { fetch: opts.fetch ?? fetch, home: opts.home ?? homedir(), env: opts.env ?? process.env, timeoutMs: opts.timeoutMs ?? 1_500 };
  const engines = opts.engines ?? [];
  const ollama = engines.find((e) => e.engine === "ollama");
  const lms = engines.find((e) => e.engine === "lmstudio");
  const others: Raw[] = engines
    .filter((e) => e.engine !== "ollama" && e.engine !== "lmstudio")
    .flatMap((e) => e.models.map((name) => ({ source: e.engine as LocalSource, name, path: null, url: e.url, quantization: quantOf(name), bytes: null, repo: /^[^/\s]+\/[^/\s]+$/.test(name) ? name : null })));
  const found = (await Promise.all([ollamaModels(o, ollama), lmstudioModels(o, lms), hfCacheModels(o), looseGgufs(o)])).flat();
  const seen = new Set<string>();
  const all = [...others, ...found].filter((r) => {
    const k = `${r.source}|${r.path ?? r.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const rank = (m: LocalModel) => (m.servable ? 0 : m.model ? 2 : m.publishable ? 4 : 6) + (m.fits === false ? 1 : 0) - (m.exact ? 0.5 : 0);
  return all.map((r) => classify(r, opts.hardware)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
