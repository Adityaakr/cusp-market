/**
 * Model manifests built from the Hugging Face Hub API, without downloading weights.
 *
 * A manifest pins one model at one commit: every weight shard, the tokenizer, the chat template and the config, each by
 * SHA-256, plus the licence, the base model and the quantization. Two roots summarise it:
 * - `weightsRoot`: a Merkle root over the weight shards only. This is the value a provider's receipts and the on-chain
 *   `ModelEntry` weights hash should carry, and what a royalty route is keyed by (SUP 3.7);
 * - `manifestRoot`: a Merkle root over every pinned file, so a change to the tokenizer or the chat template (which
 *   changes token counts and outputs) is a different manifest.
 *
 * Leaves are `sha256(0x00 || utf8(path) || 0x00 || sha256(file))`, sorted by path; inner nodes are
 * `sha256(0x01 || left || right)`; an odd node is carried up unchanged. The empty tree's root is `sha256("")`.
 */
import { createHash } from "node:crypto";

export const MANIFEST_SCHEMA = "cusp.model-manifest/1";

/** OpenRouter's quantization enum (provider feed schema v2.4), which suppliers already emit. */
export const QUANTIZATIONS = ["int4", "int8", "fp4", "mxfp4", "nvfp4", "fp6", "fp8", "mxfp8", "fp16", "bf16", "fp32", "unknown"] as const;
export type Quantization = (typeof QUANTIZATIONS)[number];

export type LicenceClass = "permissive" | "copyleft" | "non-commercial" | "custom" | "unknown";

export interface PinnedFile {
  path: string;
  sha256: string;
  size: number;
}

export interface ModelManifest {
  schema: typeof MANIFEST_SCHEMA;
  repo: string;
  /** The full 40-character commit the manifest pins. */
  commit: string;
  /** The revision asked for (a branch, tag or commit), for the record. */
  requestedRevision: string;
  /** Last modification of the repo at the time of reading, from the API. */
  lastModified: string | null;
  licence: { id: string; name: string | null; link: string | null; class: LicenceClass; needsReview: boolean };
  gated: false | "auto" | "manual" | true;
  baseModel: { repos: string[]; relation: string | null } | null;
  architecture: string | null;
  modelType: string | null;
  parameters: number | null;
  quantization: { class: Quantization; raw: string };
  /** KV-cache quantization the checkpoint declares (`kv_cache_scheme`), if any; null when it declares none. */
  kvCache: string | null;
  format: "safetensors" | "gguf" | "other";
  weights: PinnedFile[];
  tokenizer: PinnedFile[];
  /** Python that formats chat or tokenizes, for repos that ship code instead of a template. Pinned, not run. */
  tokenizerCode: PinnedFile[];
  chatTemplate: (PinnedFile & { source: "file" | "tokenizer_config.json" }) | null;
  config: PinnedFile[];
  weightsRoot: string;
  manifestRoot: string;
  totals: { weightBytes: number; shards: number };
}

const sha = (...parts: (Uint8Array | string)[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};

export function leafHash(f: Pick<PinnedFile, "path" | "sha256">): Buffer {
  if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`bad sha256 for ${f.path}`);
  return sha(Buffer.from([0]), Buffer.from(f.path, "utf8"), Buffer.from([0]), Buffer.from(f.sha256, "hex"));
}

/** Merkle root (hex) over files, sorted by path. */
export function merkleRoot(files: Pick<PinnedFile, "path" | "sha256">[]): string {
  const paths = new Set<string>();
  for (const f of files) {
    if (paths.has(f.path)) throw new Error(`duplicate path ${f.path}`);
    paths.add(f.path);
  }
  let level = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(leafHash);
  if (level.length === 0) return sha("").toString("hex");
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? sha(Buffer.from([1]), level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0].toString("hex");
}

/** Merkle inclusion proof for one path: sibling hashes bottom-up, with the side each sibling sits on. */
export function merkleProof(files: Pick<PinnedFile, "path" | "sha256">[], path: string): { sibling: string; side: "left" | "right" }[] {
  let level = [...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => ({ h: leafHash(f), mine: f.path === path }));
  if (!level.some((n) => n.mine)) throw new Error(`${path} is not in the tree`);
  const proof: { sibling: string; side: "left" | "right" }[] = [];
  while (level.length > 1) {
    const next: typeof level = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 >= level.length) {
        next.push(level[i]);
        continue;
      }
      const [l, r] = [level[i], level[i + 1]];
      if (l.mine) proof.push({ sibling: r.h.toString("hex"), side: "right" });
      if (r.mine) proof.push({ sibling: l.h.toString("hex"), side: "left" });
      next.push({ h: sha(Buffer.from([1]), l.h, r.h), mine: l.mine || r.mine });
    }
    level = next;
  }
  return proof;
}

export function verifyMerkleProof(file: Pick<PinnedFile, "path" | "sha256">, proof: { sibling: string; side: "left" | "right" }[], root: string): boolean {
  let h = leafHash(file);
  for (const p of proof) h = p.side === "right" ? sha(Buffer.from([1]), h, Buffer.from(p.sibling, "hex")) : sha(Buffer.from([1]), Buffer.from(p.sibling, "hex"), h);
  return h.toString("hex") === root;
}

// ---------------------------------------------------------------- classification

const PERMISSIVE = new Set(["apache-2.0", "mit", "bsd", "bsd-2-clause", "bsd-3-clause", "isc", "cc-by-4.0", "cc-by-sa-4.0", "openrail", "unlicense", "cc0-1.0", "zlib", "artistic-2.0", "bsl-1.0", "ecl-2.0", "pddl", "odc-by"]);
const COPYLEFT = new Set(["gpl", "gpl-2.0", "gpl-3.0", "lgpl", "lgpl-2.1", "lgpl-3.0", "agpl-3.0", "mpl-2.0", "epl-2.0", "osl-3.0"]);

/**
 * Licence class for listing. Only `permissive` lists without review: CUSP sells inference as a service, and custom
 * model licences (Llama, Gemma, "other") can restrict exactly that, which counsel reviews before listing (synthesis
 * section 8, "Model-as-a-Service licences").
 */
export function classifyLicence(id: string): LicenceClass {
  const l = id.toLowerCase();
  if (!l || l === "unknown") return "unknown";
  if (PERMISSIVE.has(l)) return "permissive";
  if (COPYLEFT.has(l)) return "copyleft";
  if (/(^|-)nc($|-)/.test(l) || l.includes("noncommercial") || l.includes("non-commercial")) return "non-commercial";
  return "custom";
}

/** GGUF type names from llama.cpp, mapped onto the OpenRouter enum (the raw name is kept alongside). */
export function quantFromGguf(name: string): Quantization {
  const n = name.toUpperCase();
  if (/^(BF16)$/.test(n)) return "bf16";
  if (/^(F16|FP16)$/.test(n)) return "fp16";
  if (/^(F32|FP32)$/.test(n)) return "fp32";
  if (/^MXFP4/.test(n)) return "mxfp4";
  if (/^I?Q8/.test(n)) return "int8";
  if (/^I?Q4/.test(n)) return "int4";
  // Q2, Q3, Q5, Q6 and the ternary types have no class in the enum; calling Q3_K_S "int4" would hide a cheaper quant.
  return "unknown";
}

/**
 * Quantization from the Hub's model info: the `quantization_config` first, then the dominant safetensors dtype.
 * Returns the class and the raw evidence it was read from.
 */
export function quantFromHub(config: Record<string, unknown> | undefined, dtypes: Record<string, number> | undefined): { class: Quantization; raw: string } {
  // Multimodal configs nest the language model's settings under text_config.
  // MLX builds (mlx-community/*) write `quantization: {group_size, bits, mode?}`, sometimes mirrored as quantization_config.
  const qc = (config?.quantization_config ?? config?.quantization ?? (config?.text_config as Record<string, unknown> | undefined)?.quantization_config) as Record<string, unknown> | undefined;
  if (qc && typeof qc === "object") {
    const method = String(qc.quant_method ?? "").toLowerCase();
    if (!method && qc.group_size !== undefined && qc.bits !== undefined) {
      const mode = String(qc.mode ?? "affine").toLowerCase();
      const mb = Number(qc.bits);
      const raw = `mlx quantization bits=${qc.bits} group_size=${qc.group_size}${qc.mode ? ` mode=${mode}` : ""}`;
      if (mode === "mxfp4") return { class: "mxfp4", raw };
      if (mode === "nvfp4") return { class: "nvfp4", raw };
      if (mode === "mxfp8") return { class: "mxfp8", raw };
      if (mode === "affine" && mb === 4) return { class: "int4", raw };
      if (mode === "affine" && mb === 8) return { class: "int8", raw };
      return { class: "unknown", raw };
    }
    const algo = String(qc.quant_algo ?? (qc as { quantization?: { quant_algo?: string } }).quantization?.quant_algo ?? "").toLowerCase();
    const fmt = String(qc.fmt ?? qc.format ?? "").toLowerCase();
    const bits = Number(qc.bits ?? qc.weight_bits ?? NaN);
    const raw = `quantization_config.quant_method=${method}${algo ? ` quant_algo=${algo}` : ""}${fmt ? ` fmt=${fmt}` : ""}${Number.isFinite(bits) ? ` bits=${bits}` : ""}`;
    if (method === "mxfp4" || algo === "mxfp4") return { class: "mxfp4", raw };
    if (algo.includes("nvfp4") || method === "nvfp4") return { class: "nvfp4", raw };
    if (method === "mxfp8" || algo === "mxfp8") return { class: "mxfp8", raw };
    if (method === "fp8" || algo.startsWith("fp8") || fmt.startsWith("e4m3") || fmt.startsWith("float8")) return { class: "fp8", raw };
    if (method === "modelopt" && algo === "mixed_precision") {
      // Per-layer algorithms; class by the majority, and keep the mix in `raw`.
      const counts = new Map<string, number>();
      for (const l of Object.values((qc.quantized_layers ?? {}) as Record<string, { quant_algo?: string }>)) counts.set(String(l.quant_algo).toLowerCase(), (counts.get(String(l.quant_algo).toLowerCase()) ?? 0) + 1);
      const mix = [...counts].sort((a, b) => b[1] - a[1]);
      const r = `${raw} layers ${mix.map(([k, v]) => `${k}=${v}`).join(" ")}`;
      const top = mix[0]?.[0] ?? "";
      if (top.includes("nvfp4")) return { class: "nvfp4", raw: r };
      if (top.startsWith("fp8")) return { class: "fp8", raw: r };
      return { class: "unknown", raw: r };
    }
    if (method === "compressed-tensors") {
      const groups = Object.values((qc.config_groups ?? {}) as Record<string, { format?: string; weights?: { num_bits?: number; type?: string } }>);
      const w = groups[0]?.weights;
      const packed = String(groups[0]?.format ?? qc.format ?? "").toLowerCase();
      const r = `${raw} format=${packed || "?"} weights=${w?.type ?? "?"}${w?.num_bits ?? "?"}`;
      if (packed.startsWith("mxfp4")) return { class: "mxfp4", raw: r };
      if (packed.startsWith("nvfp4")) return { class: "nvfp4", raw: r };
      if (w?.type === "float" && w.num_bits === 8) return { class: "fp8", raw: r };
      if (w?.type === "float" && w.num_bits === 4) return { class: "fp4", raw: r };
      if (w?.type === "int" && w.num_bits === 8) return { class: "int8", raw: r };
      if (w?.type === "int" && w.num_bits === 4) return { class: "int4", raw: r };
      return { class: "unknown", raw: r };
    }
    if (["gptq", "awq", "bitsandbytes", "hqq", "aqlm", "quanto", "eetq"].includes(method)) {
      if (bits === 8 || qc.load_in_8bit) return { class: "int8", raw };
      if (bits === 4 || qc.load_in_4bit) return { class: "int4", raw };
    }
    return { class: "unknown", raw };
  }
  const entries = Object.entries(dtypes ?? {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return { class: "unknown", raw: "no quantization_config and no safetensors dtype counts" };
  const [top] = entries[0];
  const raw = `safetensors dtypes ${entries.map(([k, v]) => `${k}=${v}`).join(" ")}`;
  const map: Record<string, Quantization> = { BF16: "bf16", F16: "fp16", F32: "fp32", F8_E4M3: "fp8", F8_E5M2: "fp8", I8: "int8", U8: "unknown", F4: "fp4" };
  return { class: map[top] ?? "unknown", raw };
}

export const WEIGHT_RE = /\.(safetensors|gguf|bin|pt|pth|npz)$/i;
export const TOKENIZER_FILES = new Set(["tokenizer.json", "tokenizer_config.json", "tokenizer.model", "vocab.json", "merges.txt", "special_tokens_map.json", "added_tokens.json", "tiktoken.model", "vocab.txt", "spiece.model"]);
export const TEMPLATE_FILES = new Set(["chat_template.jinja", "chat_template.json"]);
export const CONFIG_FILES = new Set(["config.json", "generation_config.json", "preprocessor_config.json"]);

/** The KV-cache scheme a config declares, as a short string, or null. */
export function kvCacheFromConfig(config: Record<string, unknown> | null | undefined): string | null {
  const qc = (config?.quantization_config ?? (config?.text_config as Record<string, unknown> | undefined)?.quantization_config) as Record<string, unknown> | undefined;
  const kv = qc?.kv_cache_scheme as Record<string, unknown> | null | undefined;
  if (!kv) return null;
  return Object.entries(kv)
    .filter(([, v]) => v !== null && typeof v !== "object")
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
}
