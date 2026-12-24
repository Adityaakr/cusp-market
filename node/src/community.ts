/**
 * Community models on this node (docs/spec.md section 10, "Community models"): any model its engine runs, published by
 * this provider under its own name. The model's identity is its fingerprint, the sha256 of its weights file.
 */
import { createHash } from "node:crypto";
import { basename } from "node:path";

import { communityIdProblem, MAX_COMMUNITY_MODELS, type CommunityInfo } from "@cusp/sdk/community";

import type { NodeConfig, ServedModel } from "./config";
import { sha256File } from "./hash";

/** What `models publish` found out about a model; `init --community <file>` reads the same as JSON. */
export interface CommunityEntry {
  id: string;
  engineModel: string;
  fingerprint: string;
  quantization: string;
  contextLength: number;
  supports: { tools: boolean; json: boolean; reasoning: boolean };
  community: CommunityInfo;
  /** The weights file or folder that was hashed; null when only the engine could read it. Stays on this machine. */
  path: string | null;
}

/** The program's limit for a quantization label. */
const MAX_QUANT = 16;

export function communityServed(e: CommunityEntry, now = new Date()): ServedModel {
  const bad = communityIdProblem(e.id);
  if (bad) throw new Error(`${e.id}: ${bad}`);
  if (!/^[0-9a-f]{64}$/.test(e.fingerprint)) throw new Error(`${e.id}: the fingerprint must be a sha256`);
  if (!e.engineModel || !Number.isInteger(e.contextLength) || e.contextLength < 1 || !e.community?.name) throw new Error(`${e.id}: the community model is incomplete`);
  return {
    id: e.id,
    manifestRoot: e.fingerprint,
    quantization: (e.quantization || "unknown").slice(0, MAX_QUANT),
    kvCacheDtype: null,
    contextLength: e.contextLength,
    maxOutput: Math.min(e.contextLength, 16_384),
    supports: { tools: e.supports.tools, json: e.supports.json, reasoning: e.supports.reasoning, logprobs: false },
    community: e.community,
    engineModel: e.engineModel,
    repo: null,
    commit: null,
    file: e.community.file,
    source: "community",
    weightsChecked: e.path ? { path: e.path, sha256: e.fingerprint, at: now.toISOString() } : null,
  };
}

/** The config with this model published: it replaces an earlier entry for the same file, name or engine model. */
export function withCommunity(cfg: NodeConfig, m: ServedModel, capacity = 1): NodeConfig {
  const models = cfg.models.filter((x) => x.manifestRoot !== m.manifestRoot && x.id !== m.id && x.engineModel !== m.engineModel);
  if (models.filter((x) => x.source === "community").length >= MAX_COMMUNITY_MODELS) throw new Error(`a node can publish at most ${MAX_COMMUNITY_MODELS} community models; remove one with cusp-node models unpublish <name>`);
  return { ...cfg, capacity, models: [...models, m] };
}

/**
 * One file: its sha256. Several (a split GGUF, a folder of safetensors): the sha256 of the lines `shasum -a 256` prints
 * for them in name order, so `shasum -a 256 *.safetensors | shasum -a 256` gives the same answer.
 */
export async function fingerprint(paths: string[], onBytes?: (n: number) => void): Promise<string> {
  if (!paths.length) throw new Error("no weights file to hash");
  if (paths.length === 1) return sha256File(paths[0]!, onBytes);
  const lines = createHash("sha256");
  for (const p of [...paths].sort((a, b) => (basename(a) < basename(b) ? -1 : 1))) lines.update(`${await sha256File(p, onBytes)}  ${basename(p)}\n`);
  return lines.digest("hex");
}
