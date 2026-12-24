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
  return tx;
}

/** What the wallet holds: SOL for the fee, and each mint in micro-units (0 when it has no token account yet). */
export async function walletBalances(connection: Connection, wallet: PublicKey, mints: string[]): Promise<{ lamports: bigint; micro: Record<string, bigint> }> {
  const [lamports, ...rows] = await Promise.all([
    connection.getBalance(wallet, "confirmed"),
    ...mints.map(async (m) => {
      try {
        const r = await connection.getTokenAccountBalance(await ata(wallet, new PublicKey(m)), "confirmed");
        return [m, BigInt(r.value.amount)] as const;
      } catch {
        return [m, 0n] as const;
      }
    }),
  ]);
  return { lamports: BigInt(lamports), micro: Object.fromEntries(rows) };
}
