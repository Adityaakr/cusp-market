/**
 * Receipt inclusion proofs (docs/spec.md sections 8 and 9). Leaves are `sha256(0x00 ‖ leaf bytes)`, nodes are
 * `sha256(0x01 ‖ min(a,b) ‖ max(a,b))`, and the receipt leaf is `"cusp.rcpt.v1" ‖ receiptHash`. Leaf hashes are
 * sorted and de-duplicated; each level pairs neighbours left to right and carries an odd last node up unchanged.
 * Pure and synchronous, so the browser checks a proof with no network call.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

const enc = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** Hash of the receipt leaf for a receipt hash (hex), as hex. */
export function receiptLeaf(receiptHashHex: string): string {
  return bytesToHex(sha256(concat(Uint8Array.of(0), enc.encode("cusp.rcpt.v1"), hexToBytes(receiptHashHex))));
}

export function nodeHash(aHex: string, bHex: string): string {
  const a = hexToBytes(aHex);
  const b = hexToBytes(bHex);
  const [lo, hi] = compare(a, b) <= 0 ? [a, b] : [b, a];
  return bytesToHex(sha256(concat(Uint8Array.of(1), lo, hi)));
}

/** Root over leaf hashes (hex), sorted and de-duplicated first. */
export function merkleRoot(leaves: string[]): string {
  let level = [...new Set(leaves)].sort();
  if (level.length === 0) throw new Error("no leaves");
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
  }
  return level[0]!;
}

/** Sibling list proving `leaf` is in the tree over `leaves`. */
export function merkleProof(leaves: string[], leaf: string): string[] {
  let level = [...new Set(leaves)].sort();
  let idx = level.indexOf(leaf);
  if (idx < 0) throw new Error("leaf not in tree");
  const proof: string[] = [];
  while (level.length > 1) {
    const sib = idx % 2 === 0 ? idx + 1 : idx - 1;
    if (sib < level.length) proof.push(level[sib]!);
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
    idx = Math.floor(idx / 2);
  }
  return proof;
}

/** The hash after each step of a proof, from the leaf (first) to the root (last). Odd carried nodes add no step. */
export function foldProof(leaf: string, proof: string[]): string[] {
  const out = [leaf];
  for (const sib of proof) out.push(nodeHash(out[out.length - 1]!, sib));
  return out;
}

/** Whether a proof folds from a leaf hash up to a root. */
export function verifyProof(leaf: string, proof: string[], root: string): boolean {
  return foldProof(leaf, proof).at(-1) === root;
}
