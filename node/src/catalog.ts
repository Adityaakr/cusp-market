/**
 * Map the engine's local models to CUSP model ids and pinned manifests.
 *
 * The gateway's `/v1/models` lists, per CUSP model id, the manifests it accepts (Hugging Face repo, commit, file,
 * quantization, Merkle root from `gateway/src/registry/`). A local model matches a manifest by its weights file name
 * (llama.cpp, SGLang), its Hub repo (vLLM, SGLang, LM Studio) or its `hf.co/…` Ollama name. An operator can map
 * anything else with `--map <engine-model>=<cusp-id>` or pin a build straight from the Hub with
 * `--map <engine-model>=hf:<repo>[:<file>]`. A model that matches nothing is not announced.
 */
import { basename } from "node:path";

import { buildManifest, HubClient } from "../../gateway/src/registry/hub";
import type { ServedModel } from "./config";
import type { EngineModelInfo, EngineProbe, Fetch } from "./engines/types";
import { sha256File } from "./hash";

export interface CatalogueManifest {
  root: string;
  repo: string;
  commit: string;
  file: string | null;
  quantization: string;
  base: string | null;
}

export interface CatalogueModel {
  id: string;
  contextLength: number;
  supports: { tools: boolean; json: boolean; reasoning: boolean };
  manifests: CatalogueManifest[];
}

/** Read the accepted manifests from the gateway's `GET /v1/models`. */
export async function fetchCatalogue(api: string, f: Fetch = fetch): Promise<CatalogueModel[]> {
  const r = await f(`${api.replace(/\/+$/, "")}/v1/models`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`GET ${api}/v1/models: HTTP ${r.status}`);
  const j = (await r.json()) as { data?: { id: string; context_length?: number; cusp?: { manifests?: CatalogueManifest[]; supports?: CatalogueModel["supports"] } }[] };
  return (j.data ?? []).map((m) => ({
    id: m.id,
    contextLength: m.context_length ?? 0,
    supports: m.cusp?.supports ?? { tools: false, json: false, reasoning: false },
    manifests: (m.cusp?.manifests ?? []).map((x) => ({ ...x, file: x.file ?? null, base: x.base ?? null })),
  }));
}

export interface Mapping {
  /** `<cusp-id>` or `<cusp-id>@<manifestRoot>` or `hf:<repo>[@revision][:<file>]`. */
  target: string;
}

export interface MatchResult {
  engineModel: string;
  model: ServedModel | null;
  reason: string;
}

const lc = (s: string | null | undefined) => (s ?? "").toLowerCase();

/** A GGUF quant label (`Q4_K_M`, `IQ3_XS`, `BF16`) in a name, normalised. */
export function ggufLabel(s: string | null): string | null {
  const m = /(?:^|[-_.:\s])(I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4)(?:$|[-_.\s])/i.exec(s ?? "");
  return m ? m[1]!.toUpperCase() : null;
}

function findByManifest(cat: CatalogueModel[], pred: (m: CatalogueManifest) => boolean): { model: CatalogueModel; manifest: CatalogueManifest } | null {
  for (const model of cat) for (const manifest of model.manifests) if (pred(manifest)) return { model, manifest };
  return null;
}

/** Match one engine model against the catalogue, without operator input. */
export function autoMatch(cat: CatalogueModel[], m: EngineModelInfo): { model: CatalogueModel; manifest: CatalogueManifest; how: string } | null {
  if (m.path) {
    const file = basename(m.path);
    // A catalogue file may sit in a folder of its repo (split GGUFs often do); engines report the file name.
    const hit = findByManifest(cat, (x) => !!x.file && basename(x.file) === file);
    if (hit) return { ...hit, how: `weights file ${file}` };
  }
  if (m.repo) {
    // A quantized local build (Q4_K_M in its name or its engine's label) only matches a GGUF manifest of that quant
    // in that repo: it must never pass as the repo's full-precision build.
    const quant = ggufLabel(m.name) ?? ggufLabel(m.quantization);
    let hit = quant ? findByManifest(cat, (x) => lc(x.repo) === lc(m.repo) && !!x.file && ggufLabel(x.file) === quant) : null;
    // An engine serving the repo itself (vLLM reports the repo as the model name) serves its safetensors, even when
    // the repo's name carries a label such as `-BF16`; but never when the engine itself reports a quantization.
    if (!hit && (!quant || (lc(m.name) === lc(m.repo) && !ggufLabel(m.quantization)))) hit = findByManifest(cat, (x) => lc(x.repo) === lc(m.repo) && !x.file);
    if (hit) return { ...hit, how: `hub repo ${m.repo}${quant ? ` ${quant}` : ""}` };
  }
  return null;
}

function served(engineModel: string, model: { id: string; contextLength: number; supports: CatalogueModel["supports"] }, manifest: CatalogueManifest, e: EngineModelInfo, source: ServedModel["source"]): ServedModel {
  const ctx = Math.min(e.contextLength ?? model.contextLength, model.contextLength || Number.MAX_SAFE_INTEGER);
  return {
    id: model.id,
    manifestRoot: manifest.root,
    quantization: manifest.quantization,
    kvCacheDtype: null,
    contextLength: ctx,
    maxOutput: Math.max(1, Math.min(ctx, 16_384)),
    supports: { tools: model.supports.tools && e.supportsTools !== false, json: model.supports.json, reasoning: model.supports.reasoning, logprobs: false },
    engineModel,
    repo: manifest.repo,
    commit: manifest.commit,
    file: manifest.file,
    source,
    weightsChecked: null,
  };
}

/** `Qwen/Qwen3-8B` → `qwen/qwen3-8b`; a quantized repo maps to its base model's id. */
export function cuspIdFromRepo(repo: string): string {
  return repo.toLowerCase().replace(/-(gguf|awq|gptq|fp8|mlx|int4|int8|4bit|8bit)$/i, "");
}

export interface MatchOptions {
  catalogue: CatalogueModel[];
  maps: Record<string, string>;
  hub?: HubClient;
}

export async function matchModels(probe: EngineProbe, o: MatchOptions): Promise<MatchResult[]> {
  const out: MatchResult[] = [];
  for (const e of probe.models) {
    // Ollama lists what it imported as `name` under `name:latest`.
    const target = o.maps[e.name] ?? o.maps[e.name.replace(/:latest$/, "")];
    if (target?.startsWith("hf:")) {
      const spec = target.slice(3);
      const [repoRev, file] = spec.split(":") as [string, string | undefined];
      const [repo, revision] = repoRev.split("@") as [string, string | undefined];
      const man = await buildManifest(o.hub ?? new HubClient(), repo, revision ?? "main", { ggufFile: file });
      const id = cuspIdFromRepo(man.baseModel?.repos[0] ?? repo);
      const listed = o.catalogue.find((c) => c.id === id);
      const manifest: CatalogueManifest = { root: man.manifestRoot, repo: man.repo, commit: man.commit, file: file ?? null, quantization: man.quantization.class, base: null };
      const accepted = listed?.manifests.some((x) => x.root === man.manifestRoot);
      out.push({
        engineModel: e.name,
        model: served(e.name, { id, contextLength: listed?.contextLength ?? e.contextLength ?? 8192, supports: listed?.supports ?? { tools: !!e.supportsTools, json: true, reasoning: false } }, manifest, e, "hub"),
        reason: accepted ? `pinned from the Hub: ${man.repo}@${man.commit.slice(0, 8)}` : `pinned from the Hub (${man.repo}@${man.commit.slice(0, 8)}); not in the gateway catalogue yet, so it gets canaries only`,
      });
      continue;
    }
    if (target) {
      const [id, root] = target.split("@") as [string, string | undefined];
      const model = o.catalogue.find((c) => c.id === id);
      if (!model) {
        out.push({ engineModel: e.name, model: null, reason: `--map: ${id} is not in the gateway catalogue` });
        continue;
      }
      const quant = ggufLabel(e.path ? basename(e.path) : e.name) ?? ggufLabel(e.quantization);
      const manifest =
        (root && model.manifests.find((x) => x.root === root)) ||
        (e.path && model.manifests.find((x) => x.file === basename(e.path!))) ||
        (quant && model.manifests.find((x) => ggufLabel(x.file) === quant)) ||
        (model.manifests.length === 1 ? model.manifests[0] : undefined);
      if (!manifest) {
        out.push({ engineModel: e.name, model: null, reason: `--map: say which build of ${id} with ${id}@<manifestRoot> (${model.manifests.map((x) => `${x.root.slice(0, 8)} ${x.quantization}${x.file ? ` ${x.file}` : ""}`).join(", ")})` });
        continue;
      }
      const byLabel = !root && !(e.path && manifest.file === basename(e.path));
      out.push({ engineModel: e.name, model: served(e.name, model, manifest, e, "operator"), reason: `mapped by the operator to ${id} ${manifest.quantization}${byLabel && manifest.file ? ` (${manifest.file}, chosen by quant label: run init --verify-weights where the engine exposes the file)` : ""}` });
      continue;
    }
    const hit = autoMatch(o.catalogue, e);
    if (hit) out.push({ engineModel: e.name, model: served(e.name, hit.model, hit.manifest, e, "catalogue"), reason: `matched by ${hit.how}` });
    else out.push({ engineModel: e.name, model: null, reason: "no catalogue manifest matches; serve it under your own name with cusp-node models publish, or map it with --map <engine-model>=<cusp-id>" });
  }
  return out;
}

/**
 * Check a local weights file against the manifest's pinned hash: re-pin the build from the Hub at its commit (no
 * weights are downloaded) and hash the local file. Only single-file (GGUF) builds can be checked this way.
 */
export async function verifyWeights(m: ServedModel, localPath: string, hub: HubClient = new HubClient()): Promise<{ ok: boolean; expected: string; actual: string; manifestRoot: string }> {
  if (!m.repo || !m.file) throw new Error(`${m.id}: only single-file builds (GGUF) can be checked against a local file`);
  const commit = await commitOf(m, hub);
  const man = await buildManifest(hub, m.repo, commit, { ggufFile: m.file });
  const pinned = man.weights.find((w) => w.path === m.file);
  if (!pinned) throw new Error(`${m.repo}@${commit} has no ${m.file}`);
  const actual = await sha256File(localPath);
  return { ok: actual === pinned.sha256 && man.manifestRoot === m.manifestRoot, expected: pinned.sha256, actual, manifestRoot: man.manifestRoot };
}

async function commitOf(m: ServedModel, hub: HubClient): Promise<string> {
  return m.commit ?? (await hub.modelInfo(m.repo!, "main")).sha;
}
