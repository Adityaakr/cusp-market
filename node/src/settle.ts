/**
 * Settle and distribute leg-2 vouchers (docs/spec.md section 7). Both instructions of the Solana Foundation payment
 * channels program are permissionless, so the node settles whenever it likes. For each channel whose latest voucher
 * is above what the chain has settled, it sends one transaction:
 *
 *   [create the payee's token account if missing] → [Ed25519 verify of the voucher] → settle → distribute
 *
 * `distribute` pays the settled delta to the payee (the provider authority) at once. The fee payer is the provider
 * authority by default. Devnet only from this code: the cluster sets the treasury owner compiled into that build.
 */
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";

import { decodePcChannel, distributeIx, settleIxs, type PcVoucher } from "@cusp/sdk/payment-channels";

import { MAINNET_GENESIS_HASH } from "@cusp/sdk/agent-onchain";

import type { KeyFile } from "./keys";
import type { VoucherStore } from "./vouchers";

/** `TREASURY_OWNER` compiled into each cluster's build of the payment-channels program; `distribute` needs its token account. */
export const TREASURY_OWNERS = {
  devnet: "4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap",
  /** The mainnet binary, as run on a local validator for tests. Never used to send to mainnet. */
  "localnet-mainnet-binary": "Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP",
} as const;
export type Cluster = keyof typeof TREASURY_OWNERS;

export const DEVNET_RPC = "https://api.devnet.solana.com";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

export interface ChannelView {
  channel: string;
  payee: string;
  authorizedSigner: string;
  mint: string;
  depositMicro: bigint;
  settledMicro: bigint;
  status: number;
}

export async function readChannel(conn: Connection, channel: string): Promise<ChannelView | null> {
  const acct = await conn.getAccountInfo(new PublicKey(channel), "confirmed");
  if (!acct) return null;
  const c = decodePcChannel(acct.data);
  return { channel, payee: c.payee.toBase58(), authorizedSigner: c.authorizedSigner.toBase58(), mint: c.mint.toBase58(), depositMicro: c.deposit, settledMicro: c.settled, status: c.status };
}

export interface SettleResult {
  channel: string;
  voucherMicro: string;
  settledBeforeMicro: string;
  settledAfterMicro: string;
  signature: string | null;
  skipped: string | null;
}

export interface SettleOptions {
  rpc: string;
  cluster: Cluster;
  /** Pays the fees; the provider authority by default. */
  feePayer: KeyFile;
  store: VoucherStore;
  /** Expected payee (the provider authority); a channel paying someone else is refused. */
  provider: string;
  distribute?: boolean;
  log?: (s: string) => void;
}

/** Refuse to send anything to mainnet, whatever URL was given. */
export async function assertNotMainnet(conn: Connection, cluster: Cluster): Promise<void> {
  const genesis = await conn.getGenesisHash();
  if (genesis === MAINNET_GENESIS_HASH) throw new Error("refusing to settle: this RPC is Solana mainnet, where CUSP does not run");
  if (cluster === "devnet" && genesis !== DEVNET_GENESIS) throw new Error(`this RPC is not on the network CUSP runs on (genesis ${genesis}); leave out --rpc to use the right one, or pass --cluster localnet-mainnet-binary for a local validator`);
}

export async function settleAll(o: SettleOptions): Promise<SettleResult[]> {
  const conn = new Connection(o.rpc, "confirmed");
  await assertNotMainnet(conn, o.cluster);
  const payer = Keypair.fromSecretKey(o.feePayer.secretKey);
  const treasury = new PublicKey(TREASURY_OWNERS[o.cluster]);
  const out: SettleResult[] = [];
  for (const [channel, rec] of Object.entries(o.store.book.channels)) {
    const v: PcVoucher = { channel, cumulative: rec.latest.cumulative, expiresAt: rec.latest.expiresAt, signer: rec.latest.signer, signature: rec.latest.signature };
    const want = BigInt(v.cumulative);
    const view = await readChannel(conn, channel);
    const base = { channel, voucherMicro: v.cumulative, settledBeforeMicro: view?.settledMicro.toString() ?? "0", settledAfterMicro: view?.settledMicro.toString() ?? "0", signature: null };
    if (!view) {
      out.push({ ...base, skipped: "channel account not found on this cluster" });
      continue;
    }
    if (view.payee !== o.provider) {
      out.push({ ...base, skipped: `channel pays ${view.payee}, not this provider` });
      continue;
    }
    if (view.authorizedSigner !== v.signer) {
      out.push({ ...base, skipped: `voucher signer ${v.signer} is not the channel's authorized signer ${view.authorizedSigner}` });
      continue;
    }
    if (view.settledMicro >= want) {
      o.store.markSettled(channel, view.settledMicro.toString());
      out.push({ ...base, skipped: "already settled" });
      continue;
    }
    if (want > view.depositMicro) {
      out.push({ ...base, skipped: `voucher ${want} exceeds the channel deposit ${view.depositMicro}` });
      continue;
    }
    const mint = new PublicKey(view.mint);
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }));
    for (const owner of [new PublicKey(view.payee), treasury]) {
      const ata = getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);
      if (!(await conn.getAccountInfo(ata, "confirmed"))) tx.add(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, owner, mint, TOKEN_PROGRAM_ID));
    }
    tx.add(...settleIxs(v));
    if (o.distribute !== false) {
      const acct = await conn.getAccountInfo(new PublicKey(channel), "confirmed");
      const state = decodePcChannel(acct!.data);
      tx.add(distributeIx({ channel: new PublicKey(channel), state, treasuryOwner: treasury }));
    }
    const signature = await sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed" });
    const after = await readChannel(conn, channel);
    o.store.markSettled(channel, (after?.settledMicro ?? want).toString());
    o.log?.(`settled ${channel}: ${base.settledBeforeMicro} → ${after?.settledMicro} micro-USDC (${signature})`);
    out.push({ ...base, settledAfterMicro: (after?.settledMicro ?? want).toString(), signature, skipped: null });
  }
  return out;
}
