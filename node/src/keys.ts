/**
 * Keys in the Solana CLI file format (a JSON array of the 64-byte secret key: seed then public key), so an operator
 * can use the same file with `solana` and with a wallet import. Files are written with mode 0600 and never logged; an
 * existing file is never overwritten, and one that others can read is closed again (or reported when it cannot be).
 */
import { ed25519 } from "@noble/curves/ed25519";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { encodeBase58 } from "@cusp/sdk/base58";
import type { Ed25519Seed } from "@cusp/sdk/receipt-v1";

export interface KeyFile extends Ed25519Seed {
  publicKey: string;
  secretKey: Uint8Array;
}

export function keyFromSeed(seed: Uint8Array): KeyFile {
  const pub = ed25519.getPublicKey(seed);
  const secretKey = new Uint8Array(64);
  secretKey.set(seed, 0);
  secretKey.set(pub, 32);
  return { seed: Uint8Array.from(seed), secretKey, publicKey: encodeBase58(pub) };
}

export function generateKey(): KeyFile {
  return keyFromSeed(ed25519.utils.randomPrivateKey());
}

/** Take a key file away from the group and everyone else. Returns what it did or could not do, or null when it was fine. */
export function closeKeyFile(path: string): string | null {
  if (process.platform === "win32") return null;
  const mode = statSync(path).mode & 0o777;
  if (!(mode & 0o077)) return null;
  const was = `${path} could be read by other users (mode ${mode.toString(8).padStart(4, "0")})`;
  try {
    chmodSync(path, 0o600);
    return `${was}; it is 0600 now. If others use this machine, treat the key as known to them`;
  } catch {
    return `${was} and its mode could not be changed: run chmod 600 on it`;
  }
}

export function readKeyFile(path: string): KeyFile {
  const note = closeKeyFile(path);
  if (note) process.stderr.write(`warning: ${note}\n`);
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!Array.isArray(raw) || raw.length !== 64 || !raw.every((b) => Number.isInteger(b) && b >= 0 && b < 256)) {
    throw new Error(`${path} is not a Solana keypair file (expected a JSON array of 64 bytes)`);
  }
  const bytes = Uint8Array.from(raw as number[]);
  const key = keyFromSeed(bytes.slice(0, 32));
  if (encodeBase58(bytes.slice(32)) !== key.publicKey) throw new Error(`${path}: the public half does not match the seed`);
  return key;
}

/** Write a new key file. Fails if the path exists: a key that is overwritten is gone, with whatever it held. */
export function writeKeyFile(path: string, key: KeyFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(Array.from(key.secretKey)), { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
}

/** Read the key at `path`, or create one there. Returns whether it was created. */
export function loadOrCreateKey(path: string): { key: KeyFile; created: boolean } {
  if (existsSync(path)) return { key: readKeyFile(path), created: false };
  const key = generateKey();
  writeKeyFile(path, key);
  return { key, created: true };
}
