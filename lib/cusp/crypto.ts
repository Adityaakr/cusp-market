/**
 * Hashing, signing and encoding shared by the app, the local client and the
 * gateway route: sealed-bid commitments, payment-channel vouchers and gateway
 * receipts. Ed25519 matches Solana keys, so a voucher session key or a wallet
 * signature can be checked the same way onchain.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  return "1".repeat(zeros) + digits.reverse().map((d) => ALPHABET[d]).join("");
}

export function base58Decode(str: string): Uint8Array {
  let zeros = 0;
  while (zeros < str.length && str[zeros] === "1") zeros++;
  const bytes: number[] = [];
  for (let i = zeros; i < str.length; i++) {
    const value = ALPHABET.indexOf(str[i]);
    if (value < 0) throw new Error("Invalid base58 string");
    let carry = value;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  return new Uint8Array([...new Array(zeros).fill(0), ...bytes.reverse()]);
}

const encoder = new TextEncoder();

export function utf8(s: string): Uint8Array {
  return encoder.encode(s);
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function sha256Hex(s: string): string {
  return toHex(sha256(utf8(s)));
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function randomHex(n = 16): string {
  return toHex(randomBytes(n));
}

/** A random base58 id the length of a Solana transaction signature. */
export function randomSignature(): string {
  return base58Encode(randomBytes(64));
}

export type KeyPair = { secret: Uint8Array; publicKey: Uint8Array; address: string };

export function keypairFromSecret(secret: Uint8Array): KeyPair {
  const seed = secret.slice(0, 32);
  const publicKey = ed25519.getPublicKey(seed);
  return { secret: seed, publicKey, address: base58Encode(publicKey) };
}

export function generateKeypair(): KeyPair {
  return keypairFromSecret(randomBytes(32));
}

export function sign(message: Uint8Array, secret: Uint8Array): Uint8Array {
  return ed25519.sign(message, secret.slice(0, 32));
}

export function verify(signature: string, message: Uint8Array, address: string): boolean {
  try {
    return ed25519.verify(base58Decode(signature), message, base58Decode(address));
  } catch {
    return false;
  }
}

/**
 * 32-byte account key for an id. Chain ids are base58 public keys and are used
 * as they are; local-mode ids ("blk_…", "chn_…") hash to a stand-in key, so
 * both modes sign and hash the same byte layout.
 */
export function idKey(id: string): Uint8Array {
  try {
    const raw = base58Decode(id);
    if (raw.length === 32) return raw;
  } catch {
    // not base58: a local id
  }
  return sha256(utf8(id));
}

function u64le(n: number | bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** USDC per 1M tokens as the program stores it: micro-USDC per 1M tokens. */
export function microPrice(price: number): number {
  return Math.round(price * 1_000_000);
}

/**
 * Sealed-bid commitment, the program's layout (protocol math.rs `bid_commitment`):
 * sha256("CUSP-BID-V1" || block || bidder || price u64 LE || qty u64 LE || salt[32]), hex.
 * `salt` is 32 bytes as 64 hex characters.
 */
export function bidCommitment(blockId: string, bidder: string, price: number, quantity: number, salt: string): string {
  return toHex(
    sha256(concat(utf8("CUSP-BID-V1"), idKey(blockId), idKey(bidder), u64le(microPrice(price)), u64le(Math.round(quantity)), fromHex(salt.padEnd(64, "0").slice(0, 64)))),
  );
}

/**
 * Bytes a buyer's session key signs to authorise spending from a channel, the
 * program's layout (protocol voucher.rs): "CUSP-VOUCHER-V1" || channel || cumulative u64 LE.
 * The cumulative total only ever rises, so it doubles as the replay guard; the
 * nonce the gateway tracks is bookkeeping and is not signed.
 */
export function voucherMessage(channelId: string, _nonce: number, cumulative: number): Uint8Array {
  return concat(utf8("CUSP-VOUCHER-V1"), idKey(channelId), u64le(Math.round(cumulative)));
}

/** Bytes a wallet signs to open a channel with a session key. */
export function channelAuthMessage(blockId: string, quantity: number, sessionKey: string): Uint8Array {
  return utf8(`cusp-channel:v1|${blockId}|${Math.round(quantity)}|${sessionKey}`);
}

/** Canonical receipt body the gateway signs. */
export function receiptMessage(r: {
  id: string;
  channelId: string;
  blockId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  nonce: number;
  cumulative: number;
  voucherSignature: string;
  modelDigest: string;
  spotChecked: boolean;
  spotCheckPassed: boolean | null;
  attested: boolean;
}): Uint8Array {
  return utf8(
    [
      "cusp-receipt:v1",
      r.id,
      r.channelId,
      r.blockId,
      r.model,
      r.promptTokens,
      r.completionTokens,
      r.nonce,
      r.cumulative,
      r.voucherSignature,
      r.modelDigest,
      r.spotChecked ? 1 : 0,
      r.spotCheckPassed === null ? "-" : r.spotCheckPassed ? 1 : 0,
      r.attested ? 1 : 0,
    ].join("|"),
  );
}

/** Digest standing in for a model's registered reference weights. */
export function modelDigest(model: string): string {
  return sha256Hex(`cusp-reference-weights:v1|${model}`);
}

/** Rough token count: about four characters per token. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}
