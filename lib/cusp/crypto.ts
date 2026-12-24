/**
 * Base58, hashing and Ed25519 signing for the browser wallets (the local test wallet and email accounts with an
 * embedded key). Ed25519 matches Solana keys, so a wallet signature checks the same way everywhere.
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
