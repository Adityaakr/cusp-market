/** Node-only helpers: keypair files. Import from "@cusp/sdk/node". */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

import { signingKeyFromSecret, type SigningKey } from "./crypto";
import type { SessionState, SessionStore } from "./session";

/** Read a Solana CLI keypair file (a JSON array of 64 bytes). */
export function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
}

export function saveKeypair(path: string, kp: Keypair): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
}

export function loadOrCreateKeypair(path: string): Keypair {
  try {
    return loadKeypair(path);
  } catch {
    const kp = Keypair.generate();
    saveKeypair(path, kp);
    return kp;
  }
}

export function signingKeyOf(kp: Keypair): SigningKey {
  return signingKeyFromSecret(kp.secretKey);
}

// ---------------------------------------------------------------- local validator tooling

/** Airdrop SOL on a local validator and wait for it. */
export async function airdrop(connection: Connection, to: PublicKey, sol: number): Promise<void> {
  const sig = await connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
}

/** A 6-decimal SPL mint standing in for USDC on a local validator. `authority` can mint freely. */
export async function createLocalUsdc(connection: Connection, authority: Keypair): Promise<PublicKey> {
  return createMint(connection, authority, authority.publicKey, null, 6, undefined, { commitment: "confirmed" });
}

/** Mint local test USDC (micro-units) into `owner`'s associated account, creating it if needed. */
export async function mintLocalUsdc(connection: Connection, authority: Keypair, mint: PublicKey, owner: PublicKey, amount: bigint): Promise<PublicKey> {
  const acct = await getOrCreateAssociatedTokenAccount(connection, authority, mint, owner, true, "confirmed");
  if (amount > 0n) await mintTo(connection, authority, mint, acct.address, authority, amount, [], { commitment: "confirmed" });
  return acct.address;
}

// ---------------------------------------------------------------- session mode

/** A `CuspSession` store in a JSON file (mode 0600), so a restarted buyer never re-signs or forgets a bill. */
export class FileSessionStore implements SessionStore {
  constructor(readonly path: string) {}
  load(channel: string): SessionState | null {
    try {
      const all = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, SessionState>;
      return all[channel] ?? null;
    } catch {
      return null;
    }
  }
  save(state: SessionState): void {
    let all: Record<string, SessionState> = {};
    try {
      all = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, SessionState>;
    } catch {
      /* first save */
    }
    all[state.channel] = state;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(all), { mode: 0o600 });
  }
}
