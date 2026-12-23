/**
 * Leaf encodings of docs/spec.md section 8, byte for byte as the program hashes them. Integers are little-endian.
 *
 *   score leaf   "cusp.score.v1" ‖ provider ‖ manifest_root ‖ epoch u64 ‖ score_bps u16 ‖ r u16 ‖ v u16 ‖ l u16 ‖ t u16 ‖ n u32
 *   receipt leaf "cusp.rcpt.v1" ‖ receiptHash
 *   usage leaf   "cusp.usage.v1" ‖ manifest_root ‖ epoch u64 ‖ amount u64
 */
import { decodeBase58 } from "@cusp/sdk/base58";

import { fromHex } from "./merkle";

const enc = new TextEncoder();
export const SCORE_LEAF_DOMAIN = "cusp.score.v1";
export const RECEIPT_LEAF_DOMAIN = "cusp.rcpt.v1";
export const USAGE_LEAF_DOMAIN = "cusp.usage.v1";

/** Anchor kinds of `EpochAnchor` (section 8). */
export const ANCHOR_KIND = { receipts: 0, usage: 1, score: 2 } as const;

/** UTC day number of a unix-millisecond time; score and usage epochs. */
export const dayEpoch = (unixMs: number) => Math.floor(unixMs / 86_400_000);
/** Hour number of a unix-millisecond time; receipt epochs. */
export const hourEpoch = (unixMs: number) => Math.floor(unixMs / 3_600_000);

function pubkey(b58: string): Uint8Array {
  const b = decodeBase58(b58);
  if (b.length !== 32) throw new Error(`not a 32-byte public key: ${b58}`);
  return b;
}

function bytes32(hex: string, what: string): Uint8Array {
  const b = fromHex(hex);
  if (b.length !== 32) throw new Error(`${what} must be 32 bytes of hex, got ${b.length}`);
  return b;
}

class Writer {
  private parts: Uint8Array[] = [];
  bytes(b: Uint8Array) {
    this.parts.push(b);
    return this;
  }
  str(s: string) {
    return this.bytes(enc.encode(s));
  }
  uint(value: number | bigint, size: 2 | 4 | 8) {
    const v = BigInt(value);
    if (v < 0n || v >= 1n << BigInt(8 * size)) throw new Error(`${value} does not fit in u${8 * size}`);
    const b = new Uint8Array(size);
    let x = v;
    for (let i = 0; i < size; i++) {
      b[i] = Number(x & 0xffn);
      x >>= 8n;
    }
    return this.bytes(b);
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

export interface ScoreLeaf {
  provider: string;
  manifestRoot: string;
  epoch: number;
  scoreBps: number;
  rBps: number;
  vBps: number;
  lBps: number;
  tBps: number;
  /** Effective request count in the window (rounded), all traffic with a receipt. */
  n: number;
}

export function encodeScoreLeaf(l: ScoreLeaf): Uint8Array {
  for (const [k, v] of Object.entries({ scoreBps: l.scoreBps, rBps: l.rBps, vBps: l.vBps, lBps: l.lBps, tBps: l.tBps })) {
    if (!Number.isInteger(v) || v < 0 || v > 10000) throw new Error(`${k} must be an integer in 0..10000, got ${v}`);
  }
  return new Writer()
    .str(SCORE_LEAF_DOMAIN)
    .bytes(pubkey(l.provider))
    .bytes(bytes32(l.manifestRoot, "manifest_root"))
    .uint(l.epoch, 8)
    .uint(l.scoreBps, 2)
    .uint(l.rBps, 2)
    .uint(l.vBps, 2)
    .uint(l.lBps, 2)
    .uint(l.tBps, 2)
    .uint(l.n, 4)
    .done();
}

export function encodeReceiptLeaf(receiptHashHex: string): Uint8Array {
  return new Writer().str(RECEIPT_LEAF_DOMAIN).bytes(bytes32(receiptHashHex, "receiptHash")).done();
}

export interface UsageLeaf {
  manifestRoot: string;
  epoch: number;
  /** Micro-USDC owed to the model's DevVault for the epoch. */
  amountMicro: bigint;
}

export function encodeUsageLeaf(l: UsageLeaf): Uint8Array {
  return new Writer().str(USAGE_LEAF_DOMAIN).bytes(bytes32(l.manifestRoot, "manifest_root")).uint(l.epoch, 8).uint(l.amountMicro, 8).done();
}
