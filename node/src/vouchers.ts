/**
 * Leg-2 vouchers (docs/spec.md section 7): the gateway signs the provider's next cumulative voucher on its
 * CUSP-funded Foundation payment channel after each checked response. The node keeps the latest one per channel,
 * checks the signature against the gateway key from `welcome`, and refuses any voucher that goes backwards.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import { decodeBase58 } from "@cusp/sdk/base58";
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

const MAGIC = [0x56, 0x01];

/** The Foundation program's 50 signed bytes: `56 01` ‖ channel ‖ cumulative u64 LE ‖ expires_at i64 LE. */
export function voucherPayload(channel: string, cumulative: bigint, expiresAt: bigint): Uint8Array {
  const out = new Uint8Array(50);
  out.set(MAGIC, 0);
  const ch = decodeBase58(channel);
  if (ch.length !== 32) throw new Error("channel is not a 32-byte public key");
  out.set(ch, 2);
  const dv = new DataView(out.buffer);
  dv.setBigUint64(34, cumulative, true);
  dv.setBigInt64(42, expiresAt, true);
  return out;
}

export function verifyVoucher(v: Pick<VoucherFrame, "channel" | "cumulative" | "expiresAt" | "signer" | "signature">): boolean {
  try {
    if (!/^[0-9a-f]{128}$/.test(v.signature) || !/^\d+$/.test(v.cumulative) || !/^-?\d+$/.test(v.expiresAt)) return false;
    const pk = decodeBase58(v.signer);
    if (pk.length !== 32) return false;
    return ed25519.verify(Buffer.from(v.signature, "hex"), voucherPayload(v.channel, BigInt(v.cumulative), BigInt(v.expiresAt)), pk);
  } catch {
    return false;
  }
}

export interface ChannelRecord {
  latest: Omit<VoucherFrame, "t">;
  receivedAt: number;
  /** Cumulative at the start of `day` (UTC), for "earned today". */
  day: string;
  dayStart: string;
  /** Cumulative already settled on chain, when known. */
  settled: string;
}

export interface VoucherBook {
  v: 1;
  channels: Record<string, ChannelRecord>;
}

export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export class VoucherStore {
  book: VoucherBook;

  private readonly path: string | null;

  constructor(path: string | null) {
    this.path = path;
    this.book = path && existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as VoucherBook) : { v: 1, channels: {} };
  }

  /** Accept a voucher signed by `gateway`. Returns why it was refused, or null. */
  accept(f: VoucherFrame, gateway: string | null, now = Date.now()): string | null {
    if (!gateway || f.signer !== gateway) return "voucher not signed by the gateway key from welcome";
    if (!verifyVoucher(f)) return "bad voucher signature";
    const prev = this.book.channels[f.channel];
    const cum = BigInt(f.cumulative);
    if (prev && cum < BigInt(prev.latest.cumulative)) return "voucher cumulative went backwards";
    const day = utcDay(now);
    const { t: _t, ...latest } = f;
    const dayStart = !prev ? "0" : prev.day === day ? prev.dayStart : prev.latest.cumulative;
    this.book.channels[f.channel] = { latest, receivedAt: now, day, dayStart, settled: prev?.settled ?? "0" };
    this.save();
    return null;
  }

  markSettled(channel: string, cumulative: string): void {
    const r = this.book.channels[channel];
    if (!r) return;
    r.settled = cumulative;
    this.save();
  }

  /** Micro-USDC earned today (UTC) across channels, from voucher cumulatives. */
  earnedToday(now = Date.now()): bigint {
    const day = utcDay(now);
    let sum = 0n;
    for (const r of Object.values(this.book.channels)) sum += BigInt(r.latest.cumulative) - BigInt(r.day === day ? r.dayStart : r.latest.cumulative);
    return sum;
  }

  /** Signed but not yet settled, across channels. */
  unsettled(): bigint {
    let sum = 0n;
    for (const r of Object.values(this.book.channels)) sum += BigInt(r.latest.cumulative) - BigInt(r.settled);
    return sum;
  }

  total(): bigint {
    return Object.values(this.book.channels).reduce((s, r) => s + BigInt(r.latest.cumulative), 0n);
  }

  private save(): void {
    if (!this.path) return;
    // `cusp-node settle` may run while `start` holds this book: keep the higher settled mark from disk.
    if (existsSync(this.path)) {
      try {
        const disk = JSON.parse(readFileSync(this.path, "utf8")) as VoucherBook;
        for (const [ch, r] of Object.entries(disk.channels ?? {})) {
          const mine = this.book.channels[ch];
          if (mine && BigInt(r.settled) > BigInt(mine.settled)) mine.settled = r.settled;
        }
      } catch {
        /* a torn or foreign file: ours wins */
      }
    }
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.book, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
