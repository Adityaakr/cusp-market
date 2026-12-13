/**
 * Ed25519 for the server, on the runtime's WebCrypto (Node 22, Cloudflare Workers).
 *
 * The gateway route signs and verifies once per request. Pure-JS Ed25519 builds
 * its precomputed tables on the first call of each isolate, which costs tens of
 * milliseconds of CPU: more than a Cloudflare Workers free-plan request is
 * allowed. WebCrypto's native Ed25519 costs well under a millisecond. When the
 * runtime has no Ed25519 in WebCrypto, these fall back to the pure-JS version.
 */
import { base58Decode, base58Encode, generateKeypair, keypairFromSecret, sign, verify } from "./crypto";

export type ServerKey = {
  address: string;
  sign: (message: Uint8Array) => Promise<Uint8Array>;
};

const ED25519 = { name: "Ed25519" } as const;
// DER prefix of a PKCS#8 Ed25519 private key; the 32-byte seed follows it.
const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

const subtle = (): SubtleCrypto | null => globalThis.crypto?.subtle ?? null;
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** A signing key from a 32-byte seed, or a fresh random key when `seed` is null. */
export async function serverKey(seed: Uint8Array | null): Promise<ServerKey> {
  const s = subtle();
  if (s) {
    try {
      let privateKey: CryptoKey;
      let publicKey: Uint8Array;
      if (seed) {
        const der = new Uint8Array(PKCS8_PREFIX.length + 32);
        der.set(PKCS8_PREFIX);
        der.set(seed.slice(0, 32), PKCS8_PREFIX.length);
        privateKey = await s.importKey("pkcs8", buf(der), ED25519, true, ["sign"]);
        const jwk = await s.exportKey("jwk", privateKey);
        publicKey = b64urlDecode(jwk.x!);
      } else {
        const pair = (await s.generateKey(ED25519, false, ["sign", "verify"])) as CryptoKeyPair;
        privateKey = pair.privateKey;
        publicKey = new Uint8Array(await s.exportKey("raw", pair.publicKey));
      }
      return {
        address: base58Encode(publicKey),
        sign: async (message) => new Uint8Array(await s.sign(ED25519, privateKey, buf(message))),
      };
    } catch {
      // No Ed25519 in this runtime's WebCrypto: use the pure-JS path below.
    }
  }
  const kp = seed ? keypairFromSecret(seed) : generateKeypair();
  return { address: kp.address, sign: async (message) => sign(message, kp.secret) };
}

/** Checks a base58 signature over `message` by the base58 `address`. */
export async function verifyNative(signature: string, message: Uint8Array, address: string): Promise<boolean> {
  const s = subtle();
  if (s) {
    let sig: Uint8Array;
    let pub: Uint8Array;
    try {
      sig = base58Decode(signature);
      pub = base58Decode(address);
    } catch {
      return false;
    }
    if (sig.length !== 64 || pub.length !== 32) return false;
    try {
      const key = await s.importKey("raw", buf(pub), ED25519, false, ["verify"]);
      return await s.verify(ED25519, key, buf(sig), buf(message));
    } catch (e) {
      // A key the runtime rejects is a failed check; only a missing algorithm falls through to pure JS.
      if (!(e instanceof Error && e.name === "NotSupportedError")) return false;
    }
  }
  return verify(signature, message, address);
}
