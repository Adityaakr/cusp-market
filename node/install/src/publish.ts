/**
 * Publish any model on this machine as a community model (docs/spec.md section 10): a GGUF file, or a model that
 * Ollama, LM Studio, llama-server, MLX, vLLM or another running server already has.
 *
 *   1. read what the file says about itself, and check that it can fit in this machine's memory at all;
 *   2. agree on a name, `<your handle>/<model>`, that no other provider uses;
 *   3. hash the weights: the sha256 is the model's identity on chain and on every receipt;
 *   4. import a file into Ollama when no engine serves it yet, with a context length that fits;
 *   5. load it and time a real answer. A model that answers can join, however slowly; one that does not is refused with
 *      the engine's reason, and what was imported for it is removed again.
 *
 * `prepare` changes nothing about the node. `models publish` and quickstart hand its result to the node's config.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { communityIdProblem, MAX_COMMUNITY_ID, MAX_HANDLE, slugify, speedLabel } from "@cusp/sdk/community";

import { measureModel, type BenchTarget } from "../../src/bench";
import { fingerprint, type CommunityEntry } from "../../src/community";
import { probeEngine } from "../../src/engines/adapters";
import type { EngineKind } from "../../src/engines/types";
import type { Fetch, FoundEngine } from "./engines";
import type { Hardware } from "./hardware";
import { quantOf, shellWord, type LocalModel } from "./local-models";
import { isRemoteModel } from "./remote";
import { baseOf, contextFacts, expandPath, inspectModelPath, ModelPathError, type PathModel } from "./model-path";
import type { NodeCli } from "./nodecli";
import { OLLAMA_URL, ollamaCreate, ollamaInstalled, ollamaLoadedMiB, ollamaRemove, ollamaShow, startOllama } from "./ollama";
import type { Ui } from "./ui";

/** A plain reason a model cannot be published, for the operator. */
export class PublishError extends Error {}

export interface PublishOptions {
  /** A path, or the name of a model on this machine. */
  target: string;
  /** `handle/model`, or only the handle. */
  as?: string;
  /** The name buyers see. */
  title?: string;
  base?: string;
  context?: number;
  /** The weights of a model whose server does not say where they are. */
  file?: string;
}

export interface PublishDeps {
  ui: Ui;
  fetch: Fetch;
  hw: Hardware | null;
  /** The gateway, to check that the name is free. */
  api: string;
  /** The provider's wallet, once there is one. */
  provider: string | null;
  /** The engine this node already serves from. A node uses one engine. */
  nodeEngine: { kind: string; url: string } | null;
  /** The handle this node publishes under already. */
  handle: string | null;
  engines: () => Promise<FoundEngine[]>;
  local: (engines: FoundEngine[]) => Promise<LocalModel[]>;
  /** Make Ollama answer, or say why it cannot. Quickstart may install it here. */
  ensureOllama?: () => Promise<boolean>;
  create?: typeof ollamaCreate;
  measure?: (t: BenchTarget) => Promise<{ tps: number; ttftMs: number; loadMs: number }>;
  hash?: typeof fingerprint;
  /** Free bytes on the disk that holds this folder. */
  freeBytes?: (dir: string) => Promise<number>;
}

export interface Prepared {
  entry: CommunityEntry;
  engine: { kind: EngineKind; url: string };
}

const GiB = 1024 ** 3;
const gb = (bytes: number) => `${(bytes / GiB).toFixed(1)} GB`;

/** Bits per weight, about, of the common GGUF quantizations. */
const BITS: Record<string, number> = { F32: 32, BF16: 16, F16: 16, Q8_0: 8.5, Q6_K: 6.6, Q5_K_M: 5.7, Q5_K_S: 5.5, Q5_0: 5.5, Q4_K_M: 4.9, Q4_K_S: 4.6, Q4_0: 4.6, IQ4_XS: 4.3, Q3_K_L: 4.2, Q3_K_M: 3.9, Q3_K_S: 3.5, IQ3_XS: 3.3, Q2_K: 3, IQ2_M: 2.7 };

/** What to try when a model does not run: the largest smaller quantization that should fit, with its size. */
export function smaller(quant: string | null, bytes: number | null, hw: Hardware | null): string {
  const now = BITS[(quant ?? "").toUpperCase()];
  if (!now || !bytes) return "Try a smaller quantization of it, or a smaller model.";
  const options = ["Q6_K", "Q5_K_M", "Q4_K_M", "Q3_K_M", "Q2_K"].filter((q) => BITS[q]! < now * 0.95).map((q) => ({ q, bytes: (bytes * BITS[q]!) / now }));
  const room = (hw?.modelMemoryMiB ?? 0) * 1024 ** 2 * 0.85;
  const pick = options.find((o) => o.bytes <= room);
  return pick ? `Try a smaller quantization of it: ${pick.q} would be about ${gb(pick.bytes)}.` : "Even its smallest quantization is too big for this machine: try a smaller model.";
}

/** The longest context whose cache fits beside the weights; 2,048 when nothing more does. */
export function pickContext(max: number | null, kvBytesPerToken: number | null, headroomBytes: number | null): number {
  const top = max ?? 4096;
  if (!kvBytesPerToken || headroomBytes === null) return Math.min(top, 4096);
  return [16_384, 8192, 4096].find((c) => c <= top && c * kvBytesPerToken <= headroomBytes) ?? Math.min(top, 2048);
}

/**
 * A model whose name says its safety training was removed (uncensored, abliterated): a warning, never a refusal.
 * null for any other name.
 */
export function uncensoredWarning(names: string): string | null {
  const m = /\b(uncensored|abliterated|abliteration)\b/i.exec(names);
  if (!m) return null;
  return `this model's name says "${m[1]!.toLowerCase()}": its refusals were trained or edited out. It is published under your own name and you answer for what it writes; buyers see it is a community model, not a catalogue one. Publishing anyway.`;
}

/** The name on this machine that `target` means: exact first, then the only one that contains it. */
export function findLocal(target: string, local: LocalModel[]): LocalModel {
  const t = target.toLowerCase();
  const exact = local.find((m) => [m.name, m.path].some((n) => n?.toLowerCase() === t || n?.toLowerCase() === `${t}:latest`));
  if (exact) return exact;
  const some = local.filter((m) => m.name.toLowerCase().includes(t));
  if (some.length === 1) return some[0]!;
  if (some.length) throw new PublishError(`${target} matches ${some.length} models: ${some.slice(0, 6).map((m) => m.name).join(", ")}. Give the full name.`);
  throw new PublishError(`${target} is neither a file nor a model found on this machine. See what is here with: cusp-node models list`);
}

interface Source {
  engine: { kind: EngineKind; url: string };
  /** The engine's name for it, when it is there already. */
  served: string | null;
  /** What `ollama create` starts from. */
  from: string | null;
  files: string[];
  /** The sha256 the engine states for a file this user cannot read. */
  digest: string | null;
  label: string;
  title: string | null;
  base: string | null;
  architecture: string | null;
  quantization: string | null;
  format: "gguf" | "mlx" | "hf";
  bytes: number | null;
  contextMax: number | null;
  kvBytesPerToken: number | null;
}

const kindOf = (e: FoundEngine["engine"]): EngineKind => (e === "openai" ? "openai-compatible" : e) as EngineKind;
const sameFile = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
};

const ofPath = (pm: PathModel, engine: Source["engine"], served: string | null): Source => ({
  engine,
  served,
  from: served ? null : pm.path,
  files: pm.files,
  digest: null,
  label: pm.name.replace(/\.gguf$/i, ""),
  title: pm.meta.name,
  base: pm.base,
  architecture: pm.meta.architecture,
  quantization: pm.quantization,
  format: pm.format,
  bytes: pm.files.reduce((a, f) => a + statSync(f).size, 0) || null,
  contextMax: pm.contextLength,
  kvBytesPerToken: pm.kvBytesPerToken,
});

async function inspect(path: string, hw: Hardware | null): Promise<PathModel> {
  try {
    return await inspectModelPath(path, hw);
  } catch (e) {
    if (e instanceof ModelPathError) throw new PublishError(e.message);
    throw e;
  }
}

/** Which engine serves the target, or will, and where its weights are. */
async function locate(o: PublishOptions, d: PublishDeps): Promise<Source> {
  const engines = await d.engines();
  const usable = (kind: string, url: string) => {
    if (d.nodeEngine && (d.nodeEngine.kind !== kind || d.nodeEngine.url !== url)) throw new PublishError(`this node serves from ${d.nodeEngine.kind} at ${d.nodeEngine.url}, and a node uses one engine. Load the model there and publish it by its name there, or set up a second node with its own CUSP_NODE_HOME.`);
  };
  const ollamaUrl = d.nodeEngine?.kind === "ollama" ? d.nodeEngine.url : (engines.find((e) => e.engine === "ollama")?.url ?? OLLAMA_URL);
  const ollama = async () => {
    usable("ollama", ollamaUrl);
    if (!engines.some((e) => e.engine === "ollama" && e.url === ollamaUrl) && !(await d.ensureOllama?.())) throw new PublishError("Ollama is not running, and it is what loads a model file here. Install or start it (https://ollama.com/download), or load the model in LM Studio or llama-server and publish it by its name there.");
    return { kind: "ollama" as EngineKind, url: ollamaUrl };
  };

  const fromPath = async (path: string): Promise<Source> => {
    const pm = await inspect(path, d.hw);
    // A server that already has this very file keeps serving it.
    for (const e of engines) {
      if (e.engine === "ollama" || e.engine === "lmstudio") continue;
      const p = await probeEngine(e.url, kindOf(e.engine), d.fetch as typeof fetch).catch(() => null);
      const hit = p?.models.find((m) => [m.path, m.name].some((x) => x && x.startsWith("/") && (sameFile(x, pm.path!) || sameFile(x, pm.files[0]!))));
      if (!hit) continue;
      usable(p!.kind, p!.url);
      return ofPath(pm, { kind: p!.kind, url: p!.url }, hit.name);
    }
    if (pm.format !== "gguf") {
      const start = pm.format === "mlx" ? `mlx_lm.server --model ${shellWord(pm.path!)} --port 8080` : `vllm serve ${shellWord(pm.path!)}`;
      throw new PublishError(`no running server has ${pm.path}. Start one, leave it running, and publish again:\n  ${start}`);
    }
    if (pm.files.length > 1) throw new PublishError(`Ollama cannot import a GGUF split into ${pm.files.length} files. Join them first: llama-gguf-split --merge ${shellWord(pm.path!)} ${shellWord(pm.path!.replace(/-\d{5}-of-\d{5}\.gguf$/i, ".gguf"))}`);
    return ofPath(pm, await ollama(), null);
  };

  const path = expandPath(o.target);
  if (existsSync(path)) return fromPath(path);

  // A model that runs in Ollama's cloud is not on this machine: publishing it would resell someone else's API.
  if (isRemoteModel(o.target)) throw new PublishError(`${o.target} runs in Ollama's cloud, not on this machine, so it cannot be published: a node serves only models it runs itself. Pull a local build instead (for example the same model without :cloud), or pick a catalogue model: cusp-node models catalog --fits`);
  const local = await d.local(engines);
  const m = findLocal(o.target, local);
  if (!m.publishable && !m.servable && !m.model) throw new PublishError(`${m.name}: ${m.note}`);
  if (m.source === "ollama") {
    const engine = await ollama();
    const show = await ollamaShow(m.name, d.fetch, engine.url);
    if (!show) throw new PublishError(`Ollama does not know ${m.name}; check \`ollama list\``);
    if (!show.file) throw new PublishError(`Ollama does not say which file ${m.name} is, so it has no fingerprint (a model that runs in Ollama's cloud has none)`);
    const facts = contextFacts(show.info);
    return { engine, served: m.name, from: m.name, files: existsSync(show.file) ? [show.file] : [], digest: show.digest, label: m.name.replace(/^.*\//, "").replace(/:latest$/, ""), title: typeof show.info["general.name"] === "string" ? (show.info["general.name"] as string) : null, base: baseOf(show.info), architecture: typeof show.info["general.architecture"] === "string" ? (show.info["general.architecture"] as string) : null, quantization: show.quantization ?? m.quantization, format: "gguf", bytes: m.sizeGiB === null ? null : m.sizeGiB * GiB, contextMax: facts.contextLength, kvBytesPerToken: facts.kvBytesPerToken };
  }
  if (!m.url) return fromPath(m.path!);

  // Another running server: it serves the model as it is; its weights must be found to be hashed.
  const e = engines.find((x) => x.url === m.url)!;
  usable(kindOf(e.engine), e.url);
  const engine = { kind: kindOf(e.engine), url: e.url };
  const probe = await probeEngine(e.url, engine.kind, d.fetch as typeof fetch).catch(() => null);
  const info = probe?.models.find((x) => x.name === m.name);
  const key = (s: string) => s.toLowerCase().replace(/^.*\//, "").replace(/\.gguf$/, "").replace(/-gguf$/, "").replace(/[^a-z0-9]+/g, "-");
  const twins = local.filter((x) => x.path && !x.url && (key(x.name) === key(m.name) || x.name === m.name || (m.source === "lmstudio" && x.source === "lmstudio" && key(dirname(x.name)) === key(m.name))));
  const file = o.file ? expandPath(o.file) : (info?.path ?? (m.name.startsWith("/") && existsSync(m.name) ? m.name : twins.length === 1 ? twins[0]!.path : null));
  if (!file) throw new PublishError(`${e.engine} serves ${m.name} but does not say which file it is. Name it, so it can be fingerprinted: cusp-node models publish ${shellWord(m.name)} --file <path to its .gguf file or model folder>`);
  const pm = await inspect(file, d.hw);
  return { ...ofPath(pm, engine, m.name), quantization: pm.quantization ?? info?.quantization ?? m.quantization, contextMax: info?.contextLength ?? pm.contextLength, kvBytesPerToken: null };
}

/** Whether the gateway lets this provider use the name; null when it does, or when an older gateway cannot say. */
async function refusedName(d: PublishDeps, id: string): Promise<string | null> {
  const bad = communityIdProblem(id);
  if (bad) return bad;
  const r = await d.fetch(`${d.api.replace(/\/+$/, "")}/v1/community/${id}/available${d.provider ? `?provider=${d.provider}` : ""}`, { signal: AbortSignal.timeout(8_000) }).catch(() => null);
  if (!r?.ok) return null;
  return ((await r.json()) as { reason: string | null }).reason;
}

async function chooseId(o: PublishOptions, d: PublishDeps, label: string): Promise<string> {
  // Never derived from the computer's user name, which the provider may not want to publish.
  const fallback = d.handle ?? `node-${(d.provider ?? randomBytes(4).toString("hex")).slice(0, 6).toLowerCase()}`;
  const [asHandle, asSlug] = (o.as ?? "").split("/") as [string, string | undefined];
  const slugFor = (handle: string) => asSlug || slugify(label, MAX_COMMUNITY_ID - handle.length - 1) || "model";
  if (o.as) {
    const id = `${asHandle}/${slugFor(asHandle)}`;
    const no = await refusedName(d, id);
    if (no) throw new PublishError(`${id}: ${no}`);
    return id;
  }
  for (let tries = 0; ; tries++) {
    const typed = d.ui.interactive && !d.handle ? await d.ui.ask("Your handle: buyers ask for the model as <handle>/<model>", fallback) : fallback;
    const handle = slugify(typed, MAX_HANDLE, "handle");
    const slug = d.ui.interactive ? slugify(await d.ui.ask("Model name", slugFor(handle)), MAX_COMMUNITY_ID - handle.length - 1) : slugFor(handle);
    const id = `${handle}/${slug}`;
    const no = await refusedName(d, id);
    if (!no) return id;
    if (!d.ui.interactive || tries >= 4) throw new PublishError(`${id}: ${no}. Choose another with --as <handle>/<model>`);
    d.ui.warn(`${id}: ${no}`);
  }
}

export async function prepare(o: PublishOptions, d: PublishDeps): Promise<Prepared> {
  const { ui, hw } = d;
  const s = await locate(o, d);
  ui.ok(`${s.title ?? s.label}: ${s.format.toUpperCase()}${s.architecture ? `, ${s.architecture}` : ""}, ${s.quantization ?? "unknown quantization"}${s.bytes ? `, ${gb(s.bytes)}` : ""}`);

  const memory = hw ? hw.modelMemoryMiB * 1024 ** 2 : null;
  if (hw && s.bytes && s.bytes > Math.max(hw.ramMiB, hw.modelMemoryMiB) * 1024 ** 2) throw new PublishError(`it cannot run here: the weights are ${gb(s.bytes)} and this machine has ${gb(hw.ramMiB * 1024 ** 2)} of memory. ${smaller(s.quantization, s.bytes, hw)}`);
  if (memory && s.bytes && s.bytes * 1.05 > memory) ui.warn(`tight: ${gb(s.bytes)} of weights in the ${gb(memory)} a model can use here. Trying it anyway; close other apps if it fails.`);

  // Not refused: a provider may serve a modified model. But it goes out under their own name, so they should know.
  const unfiltered = uncensoredWarning([o.target, s.label, s.title].filter(Boolean).join(" "));
  if (unfiltered) ui.warn(unfiltered);

  const id = await chooseId(o, d, s.label);

  let done = 0;
  let shown = 0;
  let sha = s.digest;
  if (s.files.length) {
    ui.say(`    hashing the weights${s.bytes ? ` (${gb(s.bytes)})` : ""} …`);
    try {
      sha = await (d.hash ?? fingerprint)(s.files, (n) => {
        done += n;
        if (s.bytes && done - shown > 4 * GiB) ui.say(`    ${gb((shown = done))} of ${gb(s.bytes)}`);
      });
    } catch (e) {
      // Ollama's service owns its store on Linux; it names each file by the sha256 it checked itself.
      if (!s.digest) throw new PublishError(`cannot read the weights: ${(e as Error).message}`);
    }
  }
  if (!sha) throw new PublishError("the weights could not be read, so there is no fingerprint");
  ui.ok(`fingerprint (sha256) ${sha}`);

  // Ollama gets a copy of the model under a name of ours, with the context set; other engines keep their own settings.
  const viaOllama = s.engine.kind === "ollama";
  const headroom = memory && s.bytes ? Math.max(0, memory - s.bytes - GiB / 2) : null;
  const context = o.context ?? (viaOllama ? pickContext(s.contextMax, s.kvBytesPerToken, headroom) : Math.min(s.contextMax ?? 4096, 131_072));
  if (s.contextMax && context > s.contextMax) throw new PublishError(`--context ${context} is more than the model's ${s.contextMax}`);
  let engineModel = s.served ?? "";
  if (viaOllama) {
    engineModel = `cusp-${id.split("/")[1]}:latest`;
    if (!s.served) {
      const store = join(homedir(), ".ollama");
      const has = existsSync(join(process.env.OLLAMA_MODELS || join(store, "models"), "blobs", `sha256-${sha}`));
      const free = await (d.freeBytes ?? (async (dir) => ((f) => f.bavail * f.bsize)(await statfs(dir))))(existsSync(store) ? store : homedir()).catch(() => Infinity);
      if (!has && s.bytes && free < s.bytes + 2 * GiB) throw new PublishError(`Ollama keeps its own copy of the file, which needs ${gb(s.bytes)}, and this disk has ${gb(free)} free. Free some space, or run it with \`llama-server -m ${shellWord(s.from!)} --jinja --port 8080\` and publish again: that needs no copy.`);
      ui.say(`    importing it into Ollama as ${engineModel}${has ? "" : " (a copy on this disk; no download)"} …`);
    }
    if (!(await (d.create ?? ollamaCreate)(engineModel, s.from!, context, s.engine.url))) throw new PublishError(`ollama create failed for ${s.from}; its reason is above`);
  }

  ui.say("    loading it and timing a real answer; this can take a few minutes …");
  let speed: { tps: number; ttftMs: number; loadMs: number };
  try {
    speed = await (d.measure ?? ((t) => measureModel(t, { fetch: d.fetch as typeof fetch })))({ url: s.engine.url, kind: s.engine.kind, engineModel });
  } catch (e) {
    if (viaOllama) await ollamaRemove(engineModel, d.fetch, s.engine.url);
    throw new PublishError(`it does not run on this machine: ${(e as Error).message}. ${smaller(s.quantization, s.bytes, hw)}`);
  }
  const memMiB = viaOllama ? await ollamaLoadedMiB(engineModel, d.fetch, s.engine.url) : null;
  ui.ok(`it runs. ${speedLabel(speed.tps)}: ${speed.tps} tokens/s, first token after ${(speed.ttftMs / 1000).toFixed(1)} s${memMiB ? `, ${gb(memMiB * 1024 ** 2)} of memory` : ""}, context ${context}`);

  const caps = viaOllama ? await ollamaShow(engineModel, d.fetch, s.engine.url) : null;
  return {
    engine: s.engine,
    entry: {
      id,
      engineModel,
      fingerprint: sha,
      quantization: s.quantization ?? quantOf(s.label) ?? "unknown",
      contextLength: context,
      supports: { tools: caps?.tools ?? false, json: s.engine.kind !== "openai-compatible" && s.engine.kind !== "lmstudio" && s.engine.kind !== "mlx", reasoning: caps?.thinking ?? false },
      community: { name: (o.title ?? s.title ?? s.label).slice(0, 80), base: (o.base ?? s.base)?.slice(0, 96) ?? null, architecture: s.architecture?.slice(0, 32) ?? null, format: s.format, file: s.files.length === 1 && !s.digest ? basename(s.files[0]!) : null, sizeBytes: s.bytes ? Math.round(s.bytes) : null, measured: { tps: speed.tps, ttftMs: speed.ttftMs, memMiB, at: Date.now() } },
      path: s.files[0] ?? null,
    },
  };
}

/** Hand the prepared model to `init --community`, for a node that is being set up. */
export async function initWith(p: Prepared, cli: Pick<NodeCli, "attached">, extra: string[] = []): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "cusp-publish-"));
  const file = join(dir, "model.json");
  try {
    writeFileSync(file, JSON.stringify(p.entry), { mode: 0o600 });
    return await cli.attached(["init", "--engine-url", p.engine.url, "--engine", p.engine.kind, "--community", file, ...extra]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Start Ollama if it is installed; false when it is not, or does not answer. */
export const ollamaReady = async (logDir: string, f: Fetch): Promise<boolean> => (await ollamaInstalled()) && (await startOllama(logDir, f));
