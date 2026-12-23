/**
 * Solana Foundation payment-channel vouchers without web3.js, so they run in a Worker (about 0.1 ms per check).
 * The signed message is exactly 50 bytes (payment-channels README, "Voucher"):
 *
 *   0x56 0x01 || channel PDA (32) || cumulative (u64 LE) || expires_at (i64 LE unix seconds, 0 = never)
 *
 * The program has no nonce: a voucher is bound to one channel incarnation by the PDA, and only a strictly higher
 * cumulative can settle. So a gateway accepts a voucher only when it is above the best one it holds.
 */
import { decodeBase58 } from "@cusp/sdk/base58";
import { signDetached, verifyDetached, publicKeyOf, type Ed25519Seed } from "@cusp/sdk/receipt-v1";

import { parseMicro } from "./money";
import type { ChannelVoucher } from "./types";

export const VOUCHER_MAGIC = Uint8Array.of(0x56, 0x01);
export const VOUCHER_PAYLOAD_LEN = 50;

export function voucherPayload(channel: string, cumulative: bigint, expiresAt = 0n): Uint8Array {
  const pda = decodeBase58(channel);
  if (pda.length !== 32) throw new RangeError("channel must be a 32-byte base58 address");
  const out = new Uint8Array(VOUCHER_PAYLOAD_LEN);
  out.set(VOUCHER_MAGIC, 0);
  out.set(pda, 2);
  const v = new DataView(out.buffer);
  v.setBigUint64(34, cumulative, true);
  v.setBigInt64(42, expiresAt, true);
  return out;
}

export function signChannelVoucher(key: Ed25519Seed, channel: string, cumulative: bigint, expiresAt = 0n): ChannelVoucher {
  return {
    channel,
    cumulative: cumulative.toString(),
    expiresAt: expiresAt.toString(),
    signer: publicKeyOf(key),
    signature: signDetached(key, voucherPayload(channel, cumulative, expiresAt)),
  };
}

export type VoucherCheck = { ok: true; cumulative: bigint; expiresAt: bigint } | { ok: false; reason: string };

/**
 * Check a voucher's shape, signature and freshness for one channel and signer. `nowSecs` is unix seconds. It does
 * not compare against what the gateway already holds; the caller does (monotonic cumulative).
 */
export function checkChannelVoucher(v: unknown, expect: { channel: string; signer: string; deposit?: bigint; nowSecs?: number }): VoucherCheck {
  const x = v as Partial<ChannelVoucher> | null;
  if (!x || typeof x !== "object") return { ok: false, reason: "voucher is not an object" };
  if (typeof x.channel !== "string" || typeof x.signer !== "string" || typeof x.signature !== "string") return { ok: false, reason: "voucher is missing channel, signer or signature" };
  let cumulative: bigint;
  let expiresAt: bigint;
  try {
    cumulative = parseMicro(x.cumulative, "cumulative");
    const exp = x.expiresAt ?? "0";
    if (typeof exp !== "string" || !/^-?\d{1,19}$/.test(exp)) throw new Error("expiresAt");
    expiresAt = BigInt(exp);
  } catch {
    return { ok: false, reason: "voucher cumulative or expiresAt is not a decimal integer" };
  }
  if (x.channel !== expect.channel) return { ok: false, reason: `voucher is for channel ${x.channel}, not ${expect.channel}` };
  if (x.signer !== expect.signer) return { ok: false, reason: `voucher signer ${x.signer} is not the channel's authorized signer ${expect.signer}` };
  if (expect.deposit !== undefined && cumulative > expect.deposit) return { ok: false, reason: `voucher cumulative ${cumulative} is above the deposit ${expect.deposit}` };
  const now = BigInt(expect.nowSecs ?? Math.floor(Date.now() / 1000));
  if (expiresAt !== 0n && expiresAt <= now) return { ok: false, reason: "voucher has expired" };
  let payload: Uint8Array;
  try {
    payload = voucherPayload(x.channel, cumulative, expiresAt);
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  if (!verifyDetached(x.signer, payload, x.signature)) return { ok: false, reason: "voucher signature does not verify" };
  return { ok: true, cumulative, expiresAt };
}

/** `x-cusp-voucher` carries the voucher as base64url JSON. */
export function encodeVoucherHeader(v: ChannelVoucher): string {
  const bytes = new TextEncoder().encode(JSON.stringify(v));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeVoucherHeader(h: string): ChannelVoucher | null {
  try {
    const b64 = h.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    return v && typeof v === "object" ? (v as ChannelVoucher) : null;
  } catch {
    return null;
  }
}
