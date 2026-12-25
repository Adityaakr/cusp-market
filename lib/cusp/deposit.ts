/**
 * Top-up: one SPL `transferChecked` from the wallet's token account into the CUSP vault's token account for the chosen
 * mint, with the wallet as fee payer (the gateway credits only a transfer the session wallet signed and paid for).
 * Built by hand so the app needs no SPL library: the instruction is index 12, amount u64 LE, decimals u8.
 */
import { PublicKey, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/** The wallet's associated token account for a mint. */
export async function ata(owner: PublicKey, mint: PublicKey): Promise<PublicKey> {
  const [a] = await PublicKey.findProgramAddress([owner.toBytes(), TOKEN_PROGRAM.toBytes(), mint.toBytes()], ATA_PROGRAM);
  return a;
}

/** USDC with 6 decimals as micro-units; null when it is not a positive amount with at most 6 decimals. */
export function toMicro(usdc: string): bigint | null {
  const t = usdc.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const v = BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
  return v > 0n ? v : null;
}

export function transferCheckedIx(o: { source: PublicKey; mint: PublicKey; destination: PublicKey; owner: PublicKey; amount: bigint; decimals: number }): TransactionInstruction {
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, o.amount, true);
  data[9] = o.decimals;
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: o.source, isSigner: false, isWritable: true },
      { pubkey: o.mint, isSigner: false, isWritable: false },
      { pubkey: o.destination, isSigner: false, isWritable: true },
      { pubkey: o.owner, isSigner: true, isWritable: false },
    ],
    data: data as never,
  });
}

/** The deposit transaction, ready for the wallet to sign and send. */
export async function depositTransaction(connection: Connection, o: { wallet: PublicKey; mint: string; tokenAccount: string; amount: bigint; decimals: number }): Promise<Transaction> {
  const mint = new PublicKey(o.mint);
  const source = await ata(o.wallet, mint);
  const tx = new Transaction().add(transferCheckedIx({ source, mint, destination: new PublicKey(o.tokenAccount), owner: o.wallet, amount: o.amount, decimals: o.decimals }));
  tx.feePayer = o.wallet;
  tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
  return withSyncSerialize(tx);
}

type SigSlot = { signature: Uint8Array | null };

/**
 * The wire bytes of a legacy transaction: signature count (compact-u16), each 64-byte signature (zeros where not yet
 * signed), then the message.
 */
export function wireBytes(signatures: SigSlot[], message: Uint8Array): Uint8Array {
  const n = signatures.length;
  const count = n < 0x80 ? [n] : [(n & 0x7f) | 0x80, n >> 7];
  const out = new Uint8Array(count.length + 64 * n + message.length);
  out.set(count, 0);
  signatures.forEach((s, i) => {
    if (s.signature) out.set(s.signature, count.length + 64 * i);
  });
  out.set(message, count.length + 64 * n);
  return out;
}

/**
 * The wallet adapters are written for web3.js 1.x, where serialize() is synchronous; in the 3.x the app uses it
 * returns a Promise, so an adapter would send or hand the wallet a Promise instead of bytes. This gives the deposit
 * transaction a synchronous serialize() with the same output.
 */
export function withSyncSerialize(tx: Transaction): Transaction {
  const t = tx as unknown as { serializeMessage(): Uint8Array; signatures: SigSlot[]; serialize: unknown };
  t.serialize = () => {
    // Compiling the message is what fills `signatures` with a slot per signer, so it has to come first: read before, a
    // transaction nobody has signed yet goes out with a signature count of 0 and the wallet refuses to read it.
    const message = t.serializeMessage();
    return wireBytes(t.signatures, message);
  };
  return tx;
}

/** Waits until a sent transaction is confirmed; throws when the network rejects it or a minute passes. */
export async function confirmed(connection: Connection, signature: string): Promise<void> {
  for (let i = 0; i < 45; i++) {
    // One failed poll says nothing about the transaction.
    const s = await connection.getSignatureStatuses([signature as never]).then((r) => r.value[0], () => null);
    if (s?.err) throw new Error("The network rejected this transaction. Nothing changed.");
    if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error("Still not confirmed after a minute. Look at the transaction before you try again: it may yet land.");
}

/**
 * What the wallet holds: SOL for the fee, and each mint in micro-units (0 when it has no token account yet). Throws when
 * the network does not answer: a balance that could not be read is not a zero.
 */
export async function walletBalances(connection: Connection, wallet: PublicKey, mints: string[]): Promise<{ lamports: bigint; micro: Record<string, bigint> }> {
  const accounts = await Promise.all(mints.map((m) => ata(wallet, new PublicKey(m))));
  const [lamports, infos] = await Promise.all([connection.getBalance(wallet, "confirmed"), connection.getMultipleAccountsInfo(accounts, "confirmed")]);
  // A token account that does not exist reads as null, so nothing here depends on an error's text (production builds of
  // web3.js leave it out). The amount is a u64 LE at byte 64 of an SPL token account.
  const rows = mints.map((m, i) => {
    const data = infos[i] ? Uint8Array.from(infos[i].data as unknown as Uint8Array) : null;
    return [m, data ? new DataView(data.buffer).getBigUint64(64, true) : 0n] as const;
  });
  return { lamports: BigInt(lamports), micro: Object.fromEntries(rows) };
}
