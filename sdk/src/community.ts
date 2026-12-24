/**
 * Community models (docs/spec.md section 10, "Community models"): a model a provider publishes from its own machine, outside the catalogue.
 * The gateway, the node and the dashboard share these rules. The model's identity is its fingerprint, the sha256 of its
 * weights file, which takes the manifest root's place in the on-chain offer and in every receipt. No dependencies.
 */

/** What a node says about a community model it serves, beside the usual NodeModel fields. */
export interface CommunityInfo {
  /** Shown to buyers. */
  name: string;
  /** The model it was made from, as its file or its provider says. Not checked by CUSP. */
  base: string | null;
  architecture: string | null;
  format: "gguf" | "mlx" | "hf";
  /** The weights file's name, never its path. */
  file: string | null;
  sizeBytes: number | null;
  /** Measured by the node when it published the model. */
  measured: { tps: number; ttftMs: number; memMiB: number | null; at: number } | null;
}

/** The program's limit for `handle/slug`. */
export const MAX_COMMUNITY_ID = 64;
export const MAX_HANDLE = 24;
/** Community models one node may announce. */
export const MAX_COMMUNITY_MODELS = 8;

const HANDLE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const SLUG = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

/** Names buyers would read as the lab that made a model, or as CUSP. Catalogue authors are refused by the gateway too. */
const RESERVED = new Set(
  "cusp cusp-fi community auto admin official system solana qwen alibaba openai google gemma deepmind meta meta-llama llama facebook mistral mistralai deepseek deepseek-ai anthropic claude xai x-ai grok nvidia microsoft moonshot moonshotai kimi zai zai-org zhipu minimax cohere apple amazon ibm ibm-granite huggingface hf ollama lmstudio unsloth".split(" "),
);
export const isReservedHandle = (handle: string): boolean => RESERVED.has(handle.toLowerCase());

/** Why this id cannot name a community model, or null when it can. */
export function communityIdProblem(id: string): string | null {
  const parts = id.split("/");
  if (parts.length !== 2) return "the name must look like your-handle/model-name";
  const [handle, slug] = parts as [string, string];
  if (!HANDLE.test(handle) || handle.length > MAX_HANDLE) return `the handle must be 1 to ${MAX_HANDLE} lowercase letters, digits or dashes`;
  if (isReservedHandle(handle)) return `the handle ${handle} is reserved; choose your own`;
  if (!SLUG.test(slug)) return "the model name must be lowercase letters, digits, dots, dashes or underscores";
  if (id.length > MAX_COMMUNITY_ID) return `the whole name must be at most ${MAX_COMMUNITY_ID} characters`;
  return null;
}

/** Any text as one part of an id: lowercase, unsupported characters become dashes. Empty when nothing is left. */
export function slugify(text: string, max: number, part: "handle" | "slug" = "slug"): string {
  const s = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(part === "handle" ? /[^a-z0-9]+/g : /[^a-z0-9._]+/g, "-")
    .replace(/[-._]{2,}/g, "-");
  const edge = (x: string) => x.replace(/^[-._]+|[-._]+$/g, "");
  return edge(edge(s).slice(0, max));
}

export type SpeedLabel = "Slow" | "Steady" | "Fast";
/** How a speed reads to a buyer: under 10 tokens/s is slower than most people read. */
export function speedLabel(tps: number): SpeedLabel {
  return tps < 10 ? "Slow" : tps < 40 ? "Steady" : "Fast";
}
