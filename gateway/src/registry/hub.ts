/**
 * A read-only Hugging Face Hub client for the model registry. It reads model info and the file tree at a commit; weight
 * shards and `tokenizer.json` are pinned by the SHA-256 the Hub stores for every LFS (or Xet) file, so nothing large is
 * downloaded. Small non-LFS files (tokenizer_config.json, the chat template, config.json) are fetched, hashed with
 * SHA-256, and checked against the git blob id the tree reports.
 *
 * `fetch` is injectable, so tests serve an in-memory Hub.
 */
import { createHash } from "node:crypto";

import {
  CONFIG_FILES,
  classifyLicence,
  MANIFEST_SCHEMA,
  merkleRoot,
  quantFromGguf,
  quantFromHub,
  kvCacheFromConfig,
  TEMPLATE_FILES,
  TOKENIZER_FILES,
  WEIGHT_RE,
  type ModelManifest,
  type PinnedFile,
} from "./manifest";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface TreeEntry {
  type: "file" | "directory";
  path: string;
  /** Git blob id (SHA-1) of the file, or of its LFS pointer. */
  oid: string;
  size: number;
  lfs?: { oid: string; size: number };
}

export interface ModelInfo {
  id: string;
  sha: string;
  lastModified?: string;
  gated?: false | "auto" | "manual" | boolean;
  tags?: string[];
  cardData?: { license?: string; license_name?: string; license_link?: string; base_model?: string | string[]; base_model_relation?: string };
  config?: Record<string, unknown>;
  safetensors?: { parameters?: Record<string, number>; total?: number };
}

export class HubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** git's blob id: sha1("blob <len>\0" || content). */
export function gitBlobId(content: Uint8Array): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

export class HubClient {
  constructor(
    // Not `= fetch`: Workers refuse a fetch called as a method.
    private readonly fetchImpl: Fetch = (url, init) => fetch(url, init),
    private readonly endpoint = "https://huggingface.co",
    private readonly token?: string,
  ) {}

  private async get(path: string): Promise<Response> {
    const res = await this.fetchImpl(`${this.endpoint}${path}`, { headers: { "user-agent": "cusp-registry/0.1", ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) } });
    if (!res.ok) throw new HubError(`GET ${path}: HTTP ${res.status}`, res.status);
    return res;
  }

  async modelInfo(repo: string, revision = "main"): Promise<ModelInfo> {
    return (await (await this.get(`/api/models/${repo}/revision/${encodeURIComponent(revision)}`)).json()) as ModelInfo;
  }

  /** The full recursive tree at a commit, following the API's `Link: rel="next"` pagination. */
  async tree(repo: string, commit: string): Promise<TreeEntry[]> {
    const out: TreeEntry[] = [];
    let path: string | null = `/api/models/${repo}/tree/${commit}?recursive=true`;
    while (path) {
      const res = await this.get(path);
      out.push(...((await res.json()) as TreeEntry[]));
      const next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
      path = next ? next.replace(this.endpoint, "") : null;
    }
    return out;
  }

  /** A small file's bytes at a commit. */
  async file(repo: string, commit: string, path: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.get(`/${repo}/resolve/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`)).arrayBuffer());
  }

  /** Commits on a revision, newest first, with their dates (for provenance; see `provenance`). */
  async commits(repo: string, revision = "main"): Promise<{ id: string; date: string; title: string }[]> {
    const out: { id: string; date: string; title: string }[] = [];
    let path: string | null = `/api/models/${repo}/commits/${encodeURIComponent(revision)}`;
    while (path) {
      const res = await this.get(path);
      out.push(...((await res.json()) as { id: string; date: string; title: string }[]));
      const next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
      path = next ? next.replace(this.endpoint, "") : null;
    }
    return out;
  }
}

export interface ManifestOptions {
  /** For GGUF repos, which file is the model (one repo holds many quantizations). */
  ggufFile?: string;
  /** Largest non-LFS file to fetch and hash (bytes). */
  maxSmallFile?: number;
}

/** Build the manifest for `repo@revision`. Throws if anything it pins cannot be pinned exactly. */
export async function buildManifest(hub: HubClient, repo: string, revision = "main", opts: ManifestOptions = {}): Promise<ModelManifest> {
  const info = await hub.modelInfo(repo, revision);
  if (!/^[0-9a-f]{40}$/.test(info.sha)) throw new Error(`${repo}@${revision}: the Hub returned no commit sha`);
  const commit = info.sha;
  const files = (await hub.tree(repo, commit)).filter((e) => e.type === "file");
  const maxSmall = opts.maxSmallFile ?? 32 * 1024 * 1024;
  const fetched = new Map<string, Uint8Array>();

  const pin = async (e: TreeEntry): Promise<PinnedFile> => {
    if (e.lfs) return { path: e.path, sha256: e.lfs.oid, size: e.lfs.size };
    if (e.size > maxSmall) throw new Error(`${e.path} is ${e.size} bytes and not in LFS; refusing to download it to hash it`);
    const bytes = await hub.file(repo, commit, e.path);
    const blob = gitBlobId(bytes);
    if (blob !== e.oid) throw new Error(`${e.path}: downloaded bytes have git blob id ${blob}, the tree says ${e.oid}`);
    fetched.set(e.path, bytes);
    return { path: e.path, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  };
  const json = (path: string): Record<string, unknown> | null => {
    const b = fetched.get(path);
    if (!b) return null;
    try {
      return JSON.parse(Buffer.from(b).toString("utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  const top = (p: string) => !p.includes("/");
  const ggufs = files.filter((f) => /\.gguf$/i.test(f.path));
  let weightEntries: TreeEntry[];
  let format: ModelManifest["format"];
  let quantization: ModelManifest["quantization"];
  if (ggufs.length) {
    format = "gguf";
    const pick = opts.ggufFile ?? (ggufs.length === 1 ? ggufs[0].path : null);
    if (!pick) throw new Error(`${repo} holds ${ggufs.length} GGUF files; pass ggufFile to choose one (${ggufs.slice(0, 5).map((g) => g.path).join(", ")}...)`);
    // Split GGUFs: name-00001-of-00003.gguf; pin every part of the chosen one.
    const stem = pick.replace(/-\d{5}-of-\d{5}\.gguf$/i, "");
    weightEntries = ggufs.filter((g) => g.path === pick || g.path.startsWith(`${stem}-`));
    const label = (pick.split("/").pop() ?? pick).replace(/\.gguf$/i, "").replace(/-\d{5}-of-\d{5}$/, "").split(/[-.]/).pop() ?? "";
    quantization = { class: quantFromGguf(label), raw: `gguf file type ${label}` };
  } else {
    weightEntries = files.filter((f) => WEIGHT_RE.test(f.path) && !/^(original|consolidated)\//.test(f.path));
    // Prefer safetensors when a repo also carries .bin copies of the same weights.
    if (weightEntries.some((f) => f.path.endsWith(".safetensors"))) weightEntries = weightEntries.filter((f) => f.path.endsWith(".safetensors"));
    // Mistral repos hold the weights twice: `consolidated.safetensors` (Mistral's own format) next to the Hugging Face
    // `model*.safetensors` that vLLM loads by default. Pin one copy.
    if (weightEntries.some((f) => top(f.path) && /^model[\w.-]*\.safetensors$/.test(f.path))) weightEntries = weightEntries.filter((f) => !(top(f.path) && /^consolidated[\w.-]*\.safetensors$/.test(f.path)));
    format = weightEntries.some((f) => f.path.endsWith(".safetensors")) ? "safetensors" : "other";
    quantization = { class: "unknown", raw: "" }; // read below, from the pinned config.json when there is one
  }
  if (!weightEntries.length) throw new Error(`${repo}@${commit}: no weight files found`);
  const unpinnable = weightEntries.filter((e) => !e.lfs);
  if (unpinnable.length) throw new Error(`${repo}@${commit}: weight files not in LFS: ${unpinnable.map((e) => e.path).join(", ")}`);

  // Tokenizer files live at the top, or in one tokenizer folder (Qwen4 ships `tokenizer-compat/` next to tiktoken).
  const name = (p: string) => p.split("/").pop() ?? p;
  const tokenizerDir = (p: string) => top(p) || /^tokenizer[\w-]*\/[^/]+$/.test(p);
  const weights = await Promise.all(weightEntries.map(pin));
  const tokenizer = await Promise.all(files.filter((f) => tokenizerDir(f.path) && TOKENIZER_FILES.has(name(f.path))).map(pin));
  // Repos that format chat in code instead of a template (encoding_k3.py, encoding_qwen4.py, tokenization_kimi.py).
  const tokenizerCode = await Promise.all(files.filter((f) => top(f.path) && /^(encoding|tokenization)_\w+\.py$/.test(f.path)).map(pin));
  const config = await Promise.all(files.filter((f) => top(f.path) && CONFIG_FILES.has(f.path)).map(pin));
  if (format !== "gguf") {
    // The pinned config.json is the better source: the API's model info carries an abbreviated config.
    const cfg = json("config.json");
    const pinned = cfg?.quantization_config || cfg?.quantization;
    quantization = quantFromHub(pinned ? cfg! : info.config, info.safetensors?.parameters);
    if (pinned) quantization = { ...quantization, raw: `config.json ${quantization.raw}` };
  }
  let chatTemplate: ModelManifest["chatTemplate"] = null;
  const templateFile = files.find((f) => top(f.path) && TEMPLATE_FILES.has(f.path)) ?? files.find((f) => tokenizerDir(f.path) && TEMPLATE_FILES.has(name(f.path)));
  if (templateFile) chatTemplate = { ...(await pin(templateFile)), source: "file" };
  else {
    const tc = tokenizer.find((t) => t.path === "tokenizer_config.json");
    if (tc && json("tokenizer_config.json")?.chat_template !== undefined) chatTemplate = { ...tc, source: "tokenizer_config.json" };
  }

  const licenceId = info.cardData?.license ?? info.tags?.find((t) => t.startsWith("license:"))?.slice(8) ?? "unknown";
  const licenceClass = classifyLicence(licenceId);
  const baseRepos = info.cardData?.base_model === undefined ? [] : ([] as string[]).concat(info.cardData.base_model);
  const relationTag = info.tags?.find((t) => /^base_model:(quantized|finetune|adapter|merge):/.test(t));
  const all = [...weights, ...tokenizer, ...tokenizerCode, ...config, ...(chatTemplate && chatTemplate.source === "file" ? [chatTemplate] : [])];

  return {
    schema: MANIFEST_SCHEMA,
    repo,
    commit,
    requestedRevision: revision,
    lastModified: info.lastModified ?? null,
    licence: { id: licenceId, name: info.cardData?.license_name ?? null, link: info.cardData?.license_link ?? null, class: licenceClass, needsReview: licenceClass !== "permissive" },
    gated: (info.gated ?? false) as ModelManifest["gated"],
    baseModel: baseRepos.length ? { repos: baseRepos, relation: info.cardData?.base_model_relation ?? relationTag?.split(":")[1] ?? null } : null,
    architecture: ((info.config?.architectures as string[] | undefined) ?? [])[0] ?? null,
    modelType: (info.config?.model_type as string | undefined) ?? null,
    parameters: info.safetensors?.total ?? null,
    quantization,
    kvCache: format === "gguf" ? null : kvCacheFromConfig(json("config.json")),
    format,
    weights: weights.sort((a, b) => (a.path < b.path ? -1 : 1)),
    tokenizer: tokenizer.sort((a, b) => (a.path < b.path ? -1 : 1)),
    tokenizerCode: tokenizerCode.sort((a, b) => (a.path < b.path ? -1 : 1)),
    chatTemplate,
    config: config.sort((a, b) => (a.path < b.path ? -1 : 1)),
    weightsRoot: merkleRoot(weights),
    manifestRoot: merkleRoot(all),
    totals: { weightBytes: weights.reduce((n, w) => n + w.size, 0), shards: weights.length },
  };
}

/**
 * Provenance for a royalty claim: the earliest commit (by date) on `revision` whose tree contains every weight shard
 * of the manifest with the same SHA-256. Which claimant wins a route, and after what challenge window, is the open K12
 * decision; this only answers the factual question the rule in K12 (a) would ask. Reads one tree per commit, oldest
 * first, and stops at the first match or after `maxCommits`.
 */
export async function earliestCommitWithWeights(hub: HubClient, m: Pick<ModelManifest, "repo" | "weights">, revision = "main", maxCommits = 50): Promise<{ commit: string; date: string } | null> {
  const want = new Map(m.weights.map((w) => [w.path, w.sha256]));
  const commits = (await hub.commits(m.repo, revision)).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, maxCommits);
  for (const c of commits) {
    const tree = await hub.tree(m.repo, c.id);
    const have = new Map(tree.filter((e) => e.lfs).map((e) => [e.path, e.lfs!.oid]));
    if ([...want].every(([p, h]) => have.get(p) === h)) return { commit: c.id, date: c.date };
  }
  return null;
}
