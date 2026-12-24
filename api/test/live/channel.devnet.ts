/**
 * Live round trip of a buyer's payment channel against a real gateway on devnet: a fresh wallet signs in, opens an
 * operator-mode channel from `POST /v1/account/channel/open`, attaches it, tops it up, and has CUSP close it, each
 * transaction built by the gateway, signed by the wallet alone and checked on chain.
 *
 *   CUSP_IT_PAYER=/path/to/funded-devnet-keypair.json npx tsx test/live/channel.devnet.ts
 *
 * The payer gives the throwaway wallet a little SOL and test USDC: it mints when it is the mint's authority,
 * otherwise it transfers from its own token account. Devnet only: it refuses any other cluster.
 * Optional: CUSP_API_URL (default https://api.cusp.fi), CUSP_IT_RPC (default the public devnet RPC), CUSP_IT_OUT (a
 * JSON file for the run's signatures and channel).
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

import { ed25519 } from "@noble/curves/ed25519";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { CuspApi } from "@cusp/sdk/api";

const API = process.env.CUSP_API_URL ?? "https://api.cusp.fi";
const RPC = process.env.CUSP_IT_RPC ?? "https://api.devnet.solana.com";
const payerPath = process.env.CUSP_IT_PAYER;
if (!payerPath) {
  console.error("set CUSP_IT_PAYER to a funded devnet keypair file");
  process.exit(2);
}
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ata = (mint: PublicKey, owner: PublicKey) => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA)[0];
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const createAtaIx = (payer: PublicKey, owner: PublicKey, mint: PublicKey) =>
  new TransactionInstruction({
    programId: ATA,
    data: Buffer.from([1]),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata(mint, owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
  });
const mintToIx = (mint: PublicKey, dest: PublicKey, authority: PublicKey, amount: bigint) =>
  new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([7]), u64(amount)]), keys: [{ pubkey: mint, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: true, isWritable: false }] });
const transferIx = (src: PublicKey, dest: PublicKey, owner: PublicKey, amount: bigint) =>
  new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([3]), u64(amount)]), keys: [{ pubkey: src, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }] });

async function tokenBalance(conn: Connection, account: PublicKey): Promise<bigint> {
  const r = await conn.getTokenAccountBalance(account).catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
}

/** Sign the gateway's unsigned transaction with the wallet alone, send it and wait for it. */
async function signAndSend(conn: Connection, wallet: Keypair, b64: string): Promise<string> {
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  assert.equal(tx.feePayer?.toBase58(), wallet.publicKey.toBase58(), "the wallet pays the fee");
  assert.deepEqual(
    tx.signatures.map((s) => s.publicKey.toBase58()),
    [wallet.publicKey.toBase58()],
    "the wallet is the only signer",
  );
  tx.sign(wallet);
  const sig = await conn.sendRawTransaction(tx.serialize());
  const bh = await conn.getLatestBlockhash("confirmed");
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
  return sig;
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const genesis = await conn.getGenesisHash();
  if (genesis !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error(`refusing to run: ${RPC} is not devnet`);
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath!, "utf8")) as number[]));
  const wallet = Keypair.generate();
  const out: Record<string, unknown> = { api: API, wallet: wallet.publicKey.toBase58() };
  const log = (k: string, v: unknown) => {
    out[k] = v;
    console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  };

  // 1. Sign in; the gateway names the mint the channel opens in.
  const signed = await new CuspApi({ baseUrl: API }).signIn(wallet.publicKey.toBase58(), (m) => ed25519.sign(m, wallet.secretKey.slice(0, 32)));
  const api = signed.client;
  const plan = await api.openChannel({ depositMicro: "2000000" });
  const mint = new PublicKey(plan.mint);
  log("mint", plan.mint);

  // 2. Fund the throwaway wallet: SOL for fees and rent, 3 test USDC.
  const walletAta = ata(mint, wallet.publicKey);
  const mintInfo = await conn.getParsedAccountInfo(mint);
  const authority = (mintInfo.value?.data as { parsed?: { info?: { mintAuthority?: string } } }).parsed?.info?.mintAuthority;
  const fund = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: wallet.publicKey, lamports: Math.round(0.05 * LAMPORTS_PER_SOL) }), createAtaIx(payer.publicKey, wallet.publicKey, mint));
  fund.add(authority === payer.publicKey.toBase58() ? mintToIx(mint, walletAta, payer.publicKey, 3_000_000n) : transferIx(ata(mint, payer.publicKey), walletAta, payer.publicKey, 3_000_000n));
  log("fund", await sendAndConfirmTransaction(conn, fund, [payer]));
  assert.equal(await tokenBalance(conn, walletAta), 3_000_000n);

  // 3. Open (a fresh plan: the first one's blockhash may have aged while funding), then attach.
  const open = await api.openChannel({ depositMicro: "2000000" });
  assert.equal(open.mode, "operator");
  log("open", await signAndSend(conn, wallet, open.transaction));
  log("channel", open.channel);
  const attached = await api.confirmChannel(open.channel);
  assert.equal(attached.attached, true);
  assert.equal(attached.depositMicro, "2000000");
  const acct = await api.account();
  assert.equal((acct as { balance?: { channel?: { address?: string } } }).balance?.channel?.address, open.channel, "GET /v1/account shows the channel");
  assert.equal(await tokenBalance(conn, walletAta), 1_000_000n);

  // 4. Top up 1 USDC, then refresh.
  const top = await api.topUpChannel({ amountMicro: "1000000" });
  assert.equal(top.channel, open.channel);
  log("topup", await signAndSend(conn, wallet, top.transaction));
  const refreshed = await api.confirmChannel(open.channel);
  assert.equal(refreshed.depositMicro, "3000000");
  assert.equal(await tokenBalance(conn, walletAta), 0n);

  // 5. Close: nothing was billed on the channel, so the whole deposit comes back to the wallet.
  let closed = await api.closeChannel({});
  for (let i = 0; i < 5 && !closed.closed && closed.by !== "wallet"; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    closed = await api.closeChannel({ channel: open.channel });
  }
  log("close", closed);
  assert.equal(closed.closed, true, "CUSP closed the channel");
  let back = 0n;
  for (let i = 0; i < 10 && back < 3_000_000n; i++) {
    back = await tokenBalance(conn, walletAta);
    if (back < 3_000_000n) await new Promise((r) => setTimeout(r, 2000));
  }
  log("refunded_micro", back.toString());
  assert.equal(back, 3_000_000n, "the unspent deposit is back in the wallet");
  if (process.env.CUSP_IT_OUT) writeFileSync(process.env.CUSP_IT_OUT, JSON.stringify(out, null, 2));
  console.log("ok: open, attach, top-up and close round trip on devnet");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
