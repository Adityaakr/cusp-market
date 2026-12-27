/**
 * The model catalogue: each CUSP model id and the manifests (pinned Hugging Face builds) accepted for it. Roots come
 * from `gateway/src/registry/cli.ts manifest <repo> [--gguf FILE]` (read-only Hub API). A node may serve a model only
 * with one of these manifest roots; anything else is unlisted and gets canaries only. The program's ModelEntry
 * accounts replace this list once registered on devnet (docs/spec.md section 8).
 */
import { IMPORTED } from "./imported";

export interface CatalogManifest {
  root: string;
  repo: string;
  commit: string;
  file?: string;
  quantization: string;
  /** Manifest of the base build this one was quantized from, when it is a quantization. */
  base?: string;
}

export interface CatalogModel {
  id: string;
  name: string;
  author: string;
  description: string;
  licence: string;
  hfRepo: string;
  /** Release family and total parameters in billions: how close another model is when this one has no live provider. */
  family: string;
  paramsB: number;
  contextLength: number;
  maxOutput: number;
  supports: { tools: boolean; json: boolean; reasoning: boolean };
  manifests: CatalogManifest[];
  /** Hold cap when a request sets no `max_tokens`. */
  defaultMaxTokens: number;
  /** Set on a community model (community.ts): never chosen for a buyer who did not name it. What its node measured. */
  community?: { tps: number | null; ttftMs: number | null };
}

/** Written by hand: the launch models, registered on chain first. */
const HAND: CatalogModel[] = [
  {
    id: "qwen/qwen3-8b",
    name: "Qwen3 8B",
    author: "qwen",
    description: "Qwen's 8B dense model with hybrid thinking. Apache-2.0.",
    licence: "apache-2.0",
    hfRepo: "Qwen/Qwen3-8B",
    family: "qwen3",
    paramsB: 8,
    contextLength: 32768,
    maxOutput: 16384,
    supports: { tools: true, json: true, reasoning: true },
    defaultMaxTokens: 4096,
    manifests: [
      { root: "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e", repo: "Qwen/Qwen3-8B", commit: "b968826d9c46dd6066d109eabc6255188de91218", quantization: "bf16" },
      { root: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", repo: "Qwen/Qwen3-8B-GGUF", commit: "7c41481f57cb95916b40956ab2f0b139b296d974", file: "Qwen3-8B-Q4_K_M.gguf", quantization: "int4", base: "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e" },
    ],
  },
  {
    id: "qwen/qwen3-4b",
    name: "Qwen3 4B",
    author: "qwen",
    description: "Qwen's 4B dense model with hybrid thinking. Apache-2.0.",
    licence: "apache-2.0",
    hfRepo: "Qwen/Qwen3-4B",
    family: "qwen3",
    paramsB: 4,
    contextLength: 32768,
    maxOutput: 16384,
    supports: { tools: true, json: true, reasoning: true },
    defaultMaxTokens: 4096,
    manifests: [
      { root: "7b8560a1e603745e261ff8570530afe903940bc3eef96c51961f179e385e2955", repo: "Qwen/Qwen3-4B", commit: "1cfa9a7208912126459214e8b04321603b3df60c", quantization: "bf16" },
      { root: "2d4972f91e876cc47330bc22662415c8acb29fc955639f4201f84fc3f8c3e503", repo: "unsloth/Qwen3-4B-GGUF", commit: "22c9fc8a8c7700b76a1789366280a6a5a1ad1120", file: "Qwen3-4B-BF16.gguf", quantization: "bf16", base: "7b8560a1e603745e261ff8570530afe903940bc3eef96c51961f179e385e2955" },
    ],
  },
  {
    id: "openai/gpt-oss-20b",
    name: "gpt-oss 20B",
    author: "openai",
    description: "Open-weight 21B mixture-of-experts reasoning model, MXFP4. Apache-2.0.",
    licence: "apache-2.0",
    hfRepo: "openai/gpt-oss-20b",
    family: "gpt-oss",
    paramsB: 21,
    contextLength: 131072,
    maxOutput: 32768,
    supports: { tools: true, json: true, reasoning: true },
    defaultMaxTokens: 8192,
    manifests: [
      { root: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f", repo: "openai/gpt-oss-20b", commit: "6cee5e81ee83917806bbde320786a8fb61efebee", quantization: "mxfp4" },
      { root: "8440b4a9771dbc1c0a101e1eb197a68a1fd76d049f35abd05c4067d11cec5425", repo: "ggml-org/gpt-oss-20b-GGUF", commit: "41e8a94d15d62070b36cf4553a0250717ecf46b8", file: "gpt-oss-20b-MXFP4.gguf", quantization: "mxfp4", base: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f" },
    ],
  },
  {
    id: "google/gemma-4-26b-a4b-it",
    name: "Gemma 4 26B A4B",
    author: "google",
    description: "Google's 26B mixture-of-experts model with 4B active parameters, instruction tuned. Apache-2.0.",
    licence: "apache-2.0",
    hfRepo: "google/gemma-4-26b-a4b-it",
    family: "gemma-4",
    paramsB: 26,
    contextLength: 262144,
    maxOutput: 32768,
    supports: { tools: true, json: true, reasoning: false },
    defaultMaxTokens: 8192,
    manifests: [{ root: "49c12d75d429c62b6d4e072d4ad628f4b78444d39b61acb23969a6a8ec0da541", repo: "google/gemma-4-26b-a4b-it", commit: "4d7ae4984b7db7de8f8457170b3f1a419ee76d52", quantization: "bf16" }],
  },
];

/** Every listed model: the launch models, then the researched ones (imported.ts, generated). */
export const CATALOG: CatalogModel[] = [...HAND, ...IMPORTED];

const BY_ID = new Map(CATALOG.map((m) => [m.id, m]));

/** Resolve `author/slug`, a bare slug, or a Hugging Face repo name to a catalogue model. */
export function findModel(id: string): CatalogModel | undefined {
  const k = id.trim().toLowerCase();
  return BY_ID.get(k) ?? CATALOG.find((m) => m.id.split("/")[1] === k || m.hfRepo.toLowerCase() === k);
}

export const isCatalogueRoot = (root: string): boolean => CATALOG.some((m) => m.manifests.some((x) => x.root === root));

export function acceptedManifest(model: CatalogModel, root: string): CatalogManifest | undefined {
  return model.manifests.find((m) => m.root === root);
}
