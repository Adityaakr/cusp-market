/**
 * The developer-claim check (docs/spec.md sections 3 and 8): before the claim verifier signs `attest_model_claim`, the
 * model's own Hugging Face repo must hold a valid `cusp.json` (gateway/src/registry/claim.ts), at a commit whose
 * tree still carries every weight shard of the registered manifest with the pinned SHA-256. Committing a file to the
 * repo that hosts the exact registered weights is the proof of control; a copy of the weights in another repo proves
 * nothing, because the entry names its repo.
 *
 * The result is the attestation's evidence: what was read, where, and its hash (the claim's `evidence_hash`), so a
 * challenger can re-run the same reads.
 */
import { createHash } from "node:crypto";

import { gitBlobId, type HubClient } from "@cusp/gateway/src/registry/hub";
import { parseClaim, type Claim } from "@cusp/gateway/src/registry/claim";
import type { ModelManifest } from "@cusp/gateway/src/registry/manifest";

export const CLAIM_FILE = "cusp.json";

export interface ModelEntryView {
  manifestRoot: string;
  hfRepo: string;
}

export interface ClaimEvidence {
  v: 1;
  manifestRoot: string;
  repo: string;
  /** The commit cusp.json was read at (the repo's main when checked). */
  commit: string;
  /** git blob id of cusp.json at that commit. */
  claimBlob: string;
  claim: Claim;
  /** Weight shards of the manifest found at that commit with the pinned SHA-256, of how many. */
  weightsMatched: number;
  weightsTotal: number;
  checkedAt: number;
}

export type ClaimCheck = { ok: true; evidence: ClaimEvidence; evidenceHash: string } | { ok: false; reason: string; evidence?: Partial<ClaimEvidence> };

/** Canonical JSON (sorted keys) of the evidence; its sha256 is the on-chain evidence_hash. */
export function evidenceBytes(e: ClaimEvidence): Uint8Array {
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v);
  return new TextEncoder().encode(JSON.stringify(canon(e)));
}

export const evidenceHash = (e: ClaimEvidence) => createHash("sha256").update(evidenceBytes(e)).digest("hex");

export async function checkClaim(hub: HubClient, entry: ModelEntryView, manifest: Pick<ModelManifest, "repo" | "weights" | "manifestRoot">, opts: { maxRoyaltyBps: number; revision?: string; now?: () => number }): Promise<ClaimCheck> {
  if (manifest.manifestRoot !== entry.manifestRoot) return { ok: false, reason: "manifest does not match the model entry" };
  if (manifest.repo !== entry.hfRepo) return { ok: false, reason: `the entry names ${entry.hfRepo}, the manifest was built from ${manifest.repo}` };
  const info = await hub.modelInfo(entry.hfRepo, opts.revision ?? "main");
  const commit = info.sha;
  const tree = await hub.tree(entry.hfRepo, commit);
  const file = tree.find((t) => t.type === "file" && t.path === CLAIM_FILE);
  if (!file) return { ok: false, reason: `no ${CLAIM_FILE} at the root of ${entry.hfRepo}@${commit.slice(0, 12)}` };
  const bytes = await hub.file(entry.hfRepo, commit, CLAIM_FILE);
  const claimBlob = gitBlobId(bytes);
  if (claimBlob !== file.oid) return { ok: false, reason: `${CLAIM_FILE} bytes do not match the tree's blob id` };
  const parsed = parseClaim(new TextDecoder().decode(bytes), { maxRoyaltyBps: opts.maxRoyaltyBps });
  if (!parsed.ok) return { ok: false, reason: parsed.error, evidence: { repo: entry.hfRepo, commit, claimBlob } };
  const have = new Map(tree.filter((t) => t.lfs).map((t) => [t.path, t.lfs!.oid]));
  const weightsMatched = manifest.weights.filter((w) => have.get(w.path) === w.sha256).length;
  const evidence: ClaimEvidence = { v: 1, manifestRoot: entry.manifestRoot, repo: entry.hfRepo, commit, claimBlob, claim: parsed.claim, weightsMatched, weightsTotal: manifest.weights.length, checkedAt: (opts.now ?? Date.now)() };
  if (weightsMatched !== manifest.weights.length) return { ok: false, reason: `${entry.hfRepo}@${commit.slice(0, 12)} no longer holds the registered weights (${weightsMatched}/${manifest.weights.length} shards match)`, evidence };
  return { ok: true, evidence, evidenceHash: evidenceHash(evidence) };
}
