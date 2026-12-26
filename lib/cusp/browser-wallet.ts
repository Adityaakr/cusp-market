/**
 * The fallback for a browser whose passkeys cannot make a wallet: a random Solana key kept in this browser only. It is
 * stored in IndexedDB encrypted with AES-GCM under a WebCrypto key that page code can use but not read out, so a copy
 * of the site's storage alone does not reveal it. It does not sync, and clearing the site's data deletes it: the
 * recovery key (exportKey in passkey.ts) is the only way back, and `importBrowserWallet` takes it.
 */
import { base58Decode, generateKeypair, keypairFromSecret, type KeyPair } from "./crypto";

const DB = "cusp-wallets";
const STORE = "keys";
type Row = { address: string; key: CryptoKey; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; at: number };

/** Reads a recovery key: base58 of 64 bytes (what wallets export) or 32, or a keypair file's JSON array. */
export function parseRecoveryKey(text: string): KeyPair {
  const t = text.trim();
  const bad = new Error("This is not a Solana private key. Paste the whole recovery key.");
  let raw: Uint8Array;
  try {
    if (t.startsWith("[")) {
      const list = JSON.parse(t) as unknown[];
      if (!list.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 256)) throw bad;
      raw = Uint8Array.from(list as number[]);
    } else {
      if (!t || t.length > 90) throw bad;
      raw = base58Decode(t);
    }
  } catch {
    throw bad;
  }
  if (raw.length !== 64 && raw.length !== 32) throw bad;
  const k = keypairFromSecret(raw);
  if (raw.length === 64 && k.publicKey.some((b, i) => b !== raw[32 + i])) throw new Error("This key does not match its address. Check that it was copied whole.");
  raw.fill(0);
  return k;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "address" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(new Error("This browser does not let CUSP store a wallet. Private windows often block it."));
  });
}

async function inStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const r = run(tx.objectStore(STORE));
      // A write counts once the transaction is on disk, not when the request succeeds.
      tx.oncomplete = () => resolve(r.result);
      tx.onerror = tx.onabort = () => reject(new Error("This browser could not store the wallet."));
    });
  } finally {
    db.close();
  }
}

async function save(k: KeyPair): Promise<void> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(k.address) }, key, new Uint8Array(k.secret));
  await inStore("readwrite", (s) => s.put({ address: k.address, key, iv, data, at: Date.now() } satisfies Row));
  // Asks the browser not to clear this site's storage when space runs low. It may say no.
  void navigator.storage?.persist?.().catch(() => false);
}

export async function createBrowserWallet(): Promise<KeyPair> {
  const k = generateKeypair();
  await save(k);
  return k;
}

export async function importBrowserWallet(text: string): Promise<KeyPair> {
  const k = parseRecoveryKey(text);
  await save(k);
  return k;
}

export async function openBrowserWallet(address: string): Promise<KeyPair> {
  const row = (await inStore("readonly", (s) => s.get(address))) as Row | undefined;
  if (!row) throw new Error("This browser no longer holds that wallet. Import its recovery key to get it back.");
  const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv, additionalData: new TextEncoder().encode(address) }, row.key, row.data));
  const k = keypairFromSecret(seed);
  seed.fill(0);
  if (k.address !== address) throw new Error("The stored wallet does not match its address.");
  return k;
}

/** The addresses this browser holds, newest first. */
export async function browserWallets(): Promise<string[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const rows = (await inStore("readonly", (s) => s.getAll())) as Row[];
    return rows.sort((a, b) => b.at - a.at).map((r) => r.address);
  } catch {
    return [];
  }
}
