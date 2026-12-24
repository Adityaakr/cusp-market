/**
 * A provider's on-chain transactions for the connected wallet to sign. They are built by the SDK (sdk/src/provider-tx.ts,
 * which `cusp-node register` and `cusp-node offer` use too); this wraps them in the app's web3.js.
 */
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { COMPUTE_BUDGET_PROGRAM, CUSP_PROGRAM, hexOfBytes, PROVIDER_INSTRUCTIONS, type ProviderTx } from "@cusp/sdk/provider-tx";
import { withSyncSerialize } from "./deposit";
import { microUsdc } from "./format";

export { bytesOfHex, modelEntry, providerAccount, ProviderTxBuilder, STAKE_COINS, SETTLEMENT_MINT, type OfferSpec, type ProviderTx } from "@cusp/sdk/provider-tx";

export function walletTransaction(wallet: PublicKey, t: ProviderTx, blockhash: string): Transaction {
  const tx = new Transaction().add(
    ...t.instructions.map((i) => new TransactionInstruction({ programId: new PublicKey(i.programId), data: i.data as never, keys: i.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })) })),
  );
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash as Transaction["recentBlockhash"];
  return withSyncSerialize(tx);
}

/** What a transaction does, in words, for the person about to sign it. */
export function describeTx(t: ProviderTx, o: { stake?: bigint | null; coin?: string } = {}): { title: string; does: string } {
  const stake = o.stake ? `${microUsdc(o.stake, { unit: false })} ${o.coin ?? "USDC"}` : "your stake";
  const models = t.models.join(", ");
  const lists = t.instructions.some((i) => hexOfBytes(i.data.subarray(0, 8)) === PROVIDER_INSTRUCTIONS.register_model);
  switch (t.kind) {
    case "register":
      return { title: "Register and stake", does: `Creates your provider record, moves ${stake} from your wallet into your stake${t.receiptKey ? ", and lets this node sign answers for you" : ""}.` };
    case "add_key":
      return { title: "Add this node", does: "Lets this node sign answers for your provider. Moves no USDC." };
    case "add_stake":
      return { title: "Add stake", does: `Moves ${stake} from your wallet into your stake.` };
    case "offers":
      return lists
        ? { title: "List the model and post prices", does: `Puts ${models} on chain under your name, with the fingerprint of the file, and publishes your prices. Moves no USDC.` }
        : { title: "Post prices", does: `Publishes your prices for ${models}. Moves no USDC.` };
    case "close_offer":
      return { title: "Close the offer", does: `Takes ${models} off the market, so it gets no more requests. Moves no USDC.` };
  }
}

/**
 * The transactions `cusp-node register` or `offer` prints on a node that only watches the wallet, pasted here to be
 * signed. Only ones this wallet pays for, that call nothing but the provider instructions of the CUSP program for this
 * wallet, are accepted.
 */
export function pastedTransactions(text: string, wallet: string): Transaction[] {
  const blobs = text.match(/[A-Za-z0-9+/]{200,}={0,2}/g) ?? [];
  if (!blobs.length) throw new Error("No transaction found. Paste everything the command printed.");
  const known = new Set<string>(Object.values(PROVIDER_INSTRUCTIONS));
  return blobs.map((b) => {
    let tx: Transaction;
    try {
      tx = Transaction.from(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
    } catch {
      throw new Error("That is not a complete transaction. Paste everything the command printed.");
    }
    if (tx.feePayer?.toBase58() !== wallet) throw new Error("This transaction is for another wallet. Connect the wallet your node is linked to.");
    for (const i of tx.instructions) {
      const program = i.programId.toBase58();
      if (program === COMPUTE_BUDGET_PROGRAM) continue;
      const name = hexOfBytes(Uint8Array.from(i.data as unknown as Uint8Array).subarray(0, 8));
      if (program !== CUSP_PROGRAM || !known.has(name) || i.keys[0]?.pubkey.toBase58() !== wallet) throw new Error("This is not a CUSP provider transaction, so it was not sent to your wallet.");
    }
    return withSyncSerialize(tx);
  });
}
