/**
 * Evidence leaves and trees exactly as program v2 checks them (`protocol/programs/cusp/src/merkle.rs`,
 * docs/protocol.md "Evidence trees"). Leaves are sha256(0x00 ‖ bytes), nodes sha256(0x01 ‖ min ‖ max); builders sort
 * leaf hashes, drop duplicates, pair left to right and carry an odd last node up. Integers are little-endian.
 */
import { sha256 } from "@noble/hashes/sha256";
import { PublicKey } from "@solana/web3.js";

import { rootBytes, u64le } from "./pda";
import type { ScoreLeafArgs } from "./client";

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};
const u16 = (n: number) => Uint8Array.of(n & 0xff, (n >> 8) & 0xff);
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};

export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** `"cusp.score.v1" ‖ provider ‖ manifest_root ‖ epoch u64 ‖ score, r, v, l, t u16 ‖ n u32`. */
export function scoreLeafBytes(epoch: bigint | number, l: ScoreLeafArgs): Uint8Array {
  const provider = l.provider instanceof PublicKey ? l.provider.toBytes() : new PublicKey(l.provider).toBytes();
  return cat(enc("cusp.score.v1"), provider, rootBytes(l.manifestRoot), u64le(epoch), u16(l.scoreBps), u16(l.rBps), u16(l.vBps), u16(l.lBps), u16(l.tBps), u32(l.nEffective));
}

/** `"cusp.rcpt.v1" ‖ receiptHash`. */
export const receiptLeafBytes = (receiptHash: Uint8Array | string) => cat(enc("cusp.rcpt.v1"), rootBytes(receiptHash));

/** `"cusp.usage.v1" ‖ manifest_root ‖ epoch u64 ‖ amount u64` (micro-USDC). */
export const usageLeafBytes = (manifestRoot: Uint8Array | string, epoch: bigint | number, amount: bigint | number) =>
  cat(enc("cusp.usage.v1"), rootBytes(manifestRoot), u64le(epoch), u64le(amount));

export const leafHash = (bytes: Uint8Array) => sha256(cat(Uint8Array.of(0), bytes));
export const nodeHash = (a: Uint8Array, b: Uint8Array) =>
  compareBytes(a, b) <= 0 ? sha256(cat(Uint8Array.of(1), a, b)) : sha256(cat(Uint8Array.of(1), b, a));

function levels(leafHashes: Uint8Array[]): Uint8Array[][] {
  if (leafHashes.length === 0) throw new Error("a Merkle tree needs at least one leaf");
  const sorted = [...leafHashes].sort(compareBytes).filter((h, i, a) => i === 0 || compareBytes(h, a[i - 1]) !== 0);
  const out = [sorted];
  while (out[out.length - 1].length > 1) {
    const cur = out[out.length - 1];
    const next: Uint8Array[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i], cur[i + 1]) : cur[i]);
    out.push(next);
  }
  return out;
}

/** The root over leaf byte strings. */
export const merkleRoot = (leaves: Uint8Array[]) => {
  const l = levels(leaves.map(leafHash));
  return l[l.length - 1][0];
};

/** Sibling hashes from the leaf up, for `post_score`. */
export function merkleProof(leaves: Uint8Array[], leaf: Uint8Array): Uint8Array[] {
  const l = levels(leaves.map(leafHash));
  const target = leafHash(leaf);
  let idx = l[0].findIndex((h) => compareBytes(h, target) === 0);
  if (idx < 0) throw new Error("leaf is not in the tree");
  const proof: Uint8Array[] = [];
  for (let k = 0; k < l.length - 1; k++) {
    if ((idx ^ 1) < l[k].length) proof.push(l[k][idx ^ 1]);
    idx >>= 1;
  }
  return proof;
}

export function verifyProof(root: Uint8Array, leaf: Uint8Array, proof: Uint8Array[]): boolean {
  let h = leafHash(leaf);
  for (const p of proof) h = nodeHash(h, p);
  return compareBytes(h, root) === 0;
}
