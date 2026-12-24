/** Ed25519 keys on web3.js `PublicKey`s, for the modules that build Solana instructions (payment channels, request auth). */
import { ed25519 } from "@noble/curves/ed25519";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils";
import { PublicKey } from "@solana/web3.js";

export { bytesToHex, hexToBytes };
export { sha256Hex } from "./receipt-v1";

/** An ed25519 key that signs vouchers or requests: a 32-byte seed. Solana keypairs carry it as `secretKey[0..32]`. */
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
