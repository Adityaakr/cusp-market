/**
 * Putting a day's score tree on chain: the attestor anchors the root (`anchor_epoch` kind Score) with the sha256 of the
 * published leaf file, then each leaf is posted through `post_score` (permissionless; anyone may repeat it from the
 * file). Idempotent: an anchor already on chain with the same root is reused, a different root is an error (anchors
 * are immutable), and a leaf whose stats already hold this epoch or a later one is skipped.
 */
import { createHash } from "node:crypto";

import { canonicalJson } from "@cusp/sdk/canonical";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";

import type { Report } from "../api/contract";
import { anchorEpochIx, AnchorKind, assertNotMainnet, CUSP_PROGRAM_V2, pdas, postScoreIx } from "./program";

type ScoreReport = Report & { kind: "score" };

export const SCORE_FILE_SCHEMA = "cusp.scores/1";

/** The published leaf file: canonical JSON of the day's leaves with their proofs. `leaves_hash` is its sha256. */
export function scoreLeafFile(day: { epoch: number; root: string; leaves: ScoreReport[] }): { text: string; hash: string } {
  const leaves = [...day.leaves]
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
    .map((l) => ({ leaf: l.leaf, bytes: l.bytes, hash: l.hash, proof: l.proof, gate: l.gate }));
  const text = canonicalJson({ schema: SCORE_FILE_SCHEMA, epoch: day.epoch, root: day.root, leaves });
  return { text, hash: createHash("sha256").update(text).digest("hex") };
}

/** EpochAnchor: discriminator, kind u8, epoch u64, root, leaves_hash, uri, count, posted_at, poster, bump. */
export function decodeAnchor(d: Buffer): { kind: number; epoch: number; root: string; leavesHash: string } {
  return { kind: d[8]!, epoch: Number(d.readBigUInt64LE(9)), root: d.subarray(17, 49).toString("hex"), leavesHash: d.subarray(49, 81).toString("hex") };
}

/** ProviderModelStats: discriminator, provider, manifest_root, five u16 scores, n u32, then epoch u64 and updates. */
export function decodeStats(d: Buffer): { scoreBps: number; epoch: number; updates: number } {
  const o = 8 + 32 + 32;
  return { scoreBps: d.readUInt16LE(o), epoch: Number(d.readBigUInt64LE(o + 14)), updates: d.readUInt32LE(o + 14 + 16) };
}

export interface AnchorResult {
  epoch: number;
  root: string;
  leavesHash: string;
  anchor: { pda: string; signature: string | null; reused: boolean };
  posted: { provider: string; manifestRoot: string; scoreBps: number; signature: string }[];
  skipped: { provider: string; manifestRoot: string; reason: string }[];
}

export async function anchorScores(c: Connection, attestor: Keypair, day: { epoch: number; root: string; leaves: ScoreReport[] }, o: { uri: string; post?: boolean; program?: PublicKey; log?: (s: string) => void }): Promise<AnchorResult> {
  await assertNotMainnet(c);
  const program = o.program ?? CUSP_PROGRAM_V2;
  const log = o.log ?? (() => undefined);
  const file = scoreLeafFile(day);
  const send = (ix: Parameters<Transaction["add"]>[0]) => sendAndConfirmTransaction(c, new Transaction().add(ix), [attestor], { commitment: "confirmed" });
  const pda = pdas.anchor(AnchorKind.Score, day.epoch, program);
  const existing = await c.getAccountInfo(pda, "confirmed");
  let signature: string | null = null;
  if (existing) {
    const a = decodeAnchor(Buffer.from(existing.data));
    if (a.root !== day.root) throw new Error(`epoch ${day.epoch} is already anchored with root ${a.root}, not ${day.root}; anchors are immutable`);
    log(`epoch ${day.epoch} already anchored with this root`);
  } else {
    signature = await send(anchorEpochIx({ poster: attestor.publicKey, kind: AnchorKind.Score, epoch: day.epoch, root: day.root, leavesHash: file.hash, uri: o.uri, count: day.leaves.length, program }));
    log(`anchored epoch ${day.epoch} root ${day.root}: ${signature}`);
  }
  const out: AnchorResult = { epoch: day.epoch, root: day.root, leavesHash: file.hash, anchor: { pda: pda.toBase58(), signature, reused: !!existing }, posted: [], skipped: [] };
  if (o.post === false) return out;
  for (const l of day.leaves) {
    const id = { provider: l.leaf.provider, manifestRoot: l.leaf.manifestRoot };
    const stats = await c.getAccountInfo(pdas.stats(new PublicKey(l.leaf.provider), l.leaf.manifestRoot, program), "confirmed");
    if (stats) {
      const s = decodeStats(Buffer.from(stats.data));
      if (s.updates > 0 && s.epoch >= day.epoch) {
        out.skipped.push({ ...id, reason: `stats already hold epoch ${s.epoch}` });
        continue;
      }
    }
    const sig = await send(postScoreIx({ payer: attestor.publicKey, epoch: day.epoch, leaf: l.leaf, proof: l.proof, program }));
    out.posted.push({ ...id, scoreBps: l.leaf.scoreBps, signature: sig });
    log(`posted ${l.leaf.provider.slice(0, 8)}… ${l.leaf.scoreBps} bps: ${sig}`);
  }
  return out;
}
