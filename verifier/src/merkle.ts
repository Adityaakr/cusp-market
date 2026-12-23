/**
 * The evidence trees of docs/spec.md section 8: leaves are sha256(0x00 ‖ leaf bytes), nodes are
 * sha256(0x01 ‖ min(a,b) ‖ max(a,b)). Sorting each pair means a proof is a plain list of sibling hashes, which is
 * what `post_score` folds on chain.
 *
 * Construction (section 9): leaf hashes are sorted ascending and de-duplicated; each level pairs neighbours left to
 * right; an odd last node is carried up unchanged (it gets no sibling at that level, so its proof is one hash
 * shorter). A tree of one leaf has that leaf's hash as its root.
 */
import { createHash } from "node:crypto";

export type Hash = Uint8Array;

export const sha256 = (...parts: Uint8Array[]): Hash => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};

export const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
export const fromHex = (h: string): Uint8Array => {
  if (!/^([0-9a-f]{2})*$/i.test(h)) throw new Error(`not hex: ${h.slice(0, 20)}`);
  return new Uint8Array(Buffer.from(h, "hex"));
};

export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

export const hashLeaf = (leaf: Uint8Array): Hash => sha256(Uint8Array.of(0), leaf);

export function hashPair(a: Hash, b: Hash): Hash {
  return compareBytes(a, b) <= 0 ? sha256(Uint8Array.of(1), a, b) : sha256(Uint8Array.of(1), b, a);
}

export interface MerkleTree {
  root: Hash;
  /** Sorted, de-duplicated leaf hashes (level 0). */
  leaves: Hash[];
  levels: Hash[][];
}

export function buildTree(leafHashes: Hash[]): MerkleTree {
  if (leafHashes.length === 0) throw new Error("a Merkle tree needs at least one leaf");
  const sorted = [...leafHashes].sort(compareBytes).filter((h, i, a) => i === 0 || compareBytes(h, a[i - 1]) !== 0);
  const levels: Hash[][] = [sorted];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next: Hash[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? hashPair(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  return { root: levels[levels.length - 1][0], leaves: sorted, levels };
}

/** Sibling hashes from the leaf up to the root. */
export function proofFor(tree: MerkleTree, leafHash: Hash): Hash[] {
  let idx = tree.leaves.findIndex((h) => compareBytes(h, leafHash) === 0);
  if (idx < 0) throw new Error(`leaf ${toHex(leafHash)} is not in the tree`);
  const proof: Hash[] = [];
  for (let l = 0; l < tree.levels.length - 1; l++) {
    const level = tree.levels[l];
    const sib = idx ^ 1;
    if (sib < level.length) proof.push(level[sib]);
    idx >>= 1;
  }
  return proof;
}

export function verifyProof(root: Hash, leafHash: Hash, proof: Hash[]): boolean {
  let h = leafHash;
  for (const p of proof) h = hashPair(h, p);
  return compareBytes(h, root) === 0;
}
