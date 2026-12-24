/**
 * `cusp-node withdraw`: move test USDC that `settle` paid into the provider authority's token account to another
 * wallet. A plain SPL transfer signed by the authority, refused on mainnet like `settle`.
 */
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync, getMint, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";

import type { KeyFile } from "./keys";
import { assertNotMainnet, type Cluster } from "./settle";

/** Circle's devnet USDC: the gateway's default leg-2 mint. */
export const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

export interface WithdrawOptions {
  rpc: string;
  cluster: Cluster;
  authority: KeyFile;
  to: string;
  mint: string;
  /** Micro-units; null withdraws the whole balance. */
  amount: bigint | null;
}

export interface WithdrawResult {
  from: string;
  to: string;
  mint: string;
  amountMicro: string;
  balanceBeforeMicro: string;
  signature: string | null;
}

/** "1.5" → 1500000 at 6 decimals. */
export function parseAmount(s: string, decimals = 6): bigint {
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`amount must be a decimal number, got ${s}`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`at most ${decimals} decimals`);
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

export async function withdraw(o: WithdrawOptions): Promise<WithdrawResult> {
  const conn = new Connection(o.rpc, "confirmed");
  await assertNotMainnet(conn, o.cluster);
  const owner = Keypair.fromSecretKey(o.authority.secretKey);
  const mint = new PublicKey(o.mint);
  const to = new PublicKey(o.to);
  const fromAta = getAssociatedTokenAddressSync(mint, owner.publicKey, true, TOKEN_PROGRAM_ID);
  const toAta = getAssociatedTokenAddressSync(mint, to, true, TOKEN_PROGRAM_ID);
  const bal = await getAccount(conn, fromAta, "confirmed").then(
    (a) => a.amount,
    () => 0n,
  );
  const amount = o.amount ?? bal;
  const base = { from: owner.publicKey.toBase58(), to: o.to, mint: o.mint, amountMicro: amount.toString(), balanceBeforeMicro: bal.toString() };
  if (amount === 0n) return { ...base, signature: null };
  if (amount > bal) throw new Error(`balance is ${bal} micro-units, asked for ${amount}`);
  const { decimals } = await getMint(conn, mint, "confirmed");
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, toAta, to, mint, TOKEN_PROGRAM_ID),
    createTransferCheckedInstruction(fromAta, mint, toAta, owner.publicKey, amount, decimals, [], TOKEN_PROGRAM_ID),
  );
  const signature = await sendAndConfirmTransaction(conn, tx, [owner], { commitment: "confirmed" });
  return { ...base, signature };
}
