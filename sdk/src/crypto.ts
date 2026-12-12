import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils";
import { PublicKey } from "@solana/web3.js";

import { BID_DOMAIN, VOUCHER_MAGIC } from "./constants";

const enc = (s: string) => new TextEncoder().encode(s);

function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

function i64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export { bytesToHex, hexToBytes };

export function sha256Hex(data: Uint8Array | string): string {
  return bytesToHex(sha256(typeof data === "string" ? enc(data) : data));
}

/** Seed of a model's registry account: sha256 of its id. */
export function modelHash(modelId: string): Uint8Array {
  return sha256(enc(modelId));
}

/** The sealed-bid commitment: sha256("CUSP-BID" || block || bidder || price || qty || salt). */
export function bidCommitment(block: PublicKey, bidder: PublicKey, price: bigint, qty: bigint, salt: Uint8Array): Uint8Array {
  if (salt.length !== 32) throw new Error("salt must be 32 bytes");
  return sha256(concat(enc(BID_DOMAIN), block.toBytes(), bidder.toBytes(), u64le(price), u64le(qty), salt));
}

export function randomSalt(): Uint8Array {
  return randomBytes(32);
}

/**
 * The 50 bytes a voucher signs, the Solana Foundation payment-channels wire format:
 * `[0x56, 0x01] || channel (32) || cumulative tokens (u64 LE) || expires_at (i64 LE, unix seconds; 0 = never)`.
 */
export function voucherMessage(channel: PublicKey, cumulative: bigint, expiresAt: bigint = 0n): Uint8Array {
  return concat(VOUCHER_MAGIC, channel.toBytes(), u64le(cumulative), i64le(expiresAt));
}

/** A buyer-signed promise that `cumulative` tokens have been consumed on `channel`. */
export interface Voucher {
  channel: string;
  cumulative: string;
  /** Unix seconds after which the voucher cannot settle; "0" or absent means it does not expire. */
  expiresAt?: string;
  /** Hex ed25519 signature by the channel's signer key. */
  signature: string;
}

/** A voucher's expiry as a bigint (0n when it does not expire). */
export function voucherExpiry(v: Pick<Voucher, "expiresAt">): bigint {
  return BigInt(v.expiresAt ?? "0");
}

/** An ed25519 key that signs vouchers or receipts: a 32-byte seed. Solana keypairs carry it as `secretKey[0..32]`. */
export interface SigningKey {
  publicKey: PublicKey;
  seed: Uint8Array;
}

export function signingKeyFromSecret(secretKey: Uint8Array): SigningKey {
  const seed = secretKey.slice(0, 32);
  return { seed, publicKey: new PublicKey(ed25519.getPublicKey(seed)) };
}

export function newSigningKey(): SigningKey {
  const seed = randomBytes(32);
  return { seed, publicKey: new PublicKey(ed25519.getPublicKey(seed)) };
}

export function sign(key: SigningKey, message: Uint8Array): Uint8Array {
  return ed25519.sign(message, key.seed);
}

export function verify(publicKey: PublicKey, message: Uint8Array, signature: Uint8Array): boolean {
  try {
    return ed25519.verify(signature, message, publicKey.toBytes());
  } catch {
    return false;
  }
}

export function signVoucher(key: SigningKey, channel: PublicKey, cumulative: bigint, expiresAt: bigint = 0n): Voucher {
  const signature = bytesToHex(sign(key, voucherMessage(channel, cumulative, expiresAt)));
  return { channel: channel.toBase58(), cumulative: cumulative.toString(), expiresAt: expiresAt.toString(), signature };
}

export function verifyVoucher(v: Voucher, signer: PublicKey): boolean {
  return verify(signer, voucherMessage(new PublicKey(v.channel), BigInt(v.cumulative), voucherExpiry(v)), hexToBytes(v.signature));
}
