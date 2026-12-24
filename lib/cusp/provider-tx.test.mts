import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { describeTx, pastedTransactions, ProviderTxBuilder, STAKE_COINS, walletTransaction, type OfferSpec, type ProviderTx } from "./provider-tx.ts";

const WALLET = "2BZC2geMwfhaRTVG2foMbDvj4SG2nuGyPvauFDbVrwE1";
const NODE = STAKE_COINS[0].mint; // any other key
const wallet = new PublicKey(WALLET);
const BLOCKHASH = PublicKey.default.toBase58();
const offer: OfferSpec = { model: "qwen/qwen3-8b", manifestRoot: "12".repeat(32), priceIn: 50_000n, priceOut: 200_000n, priceCached: 50_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "int4", supports: { tools: true, json: true, reasoning: false } };
const plan = new ProviderTxBuilder(WALLET).plan({ register: { name: "n", stake: 10_000_000n }, receiptKey: NODE, offers: [offer] });
const b64 = (tx: Transaction) => {
  tx.serializeMessage();
  return Buffer.from((tx as unknown as { serialize(): Uint8Array }).serialize()).toString("base64");
};

test("the app's web3.js carries the plan unchanged, the wallet first and the node second", () => {
  const tx = walletTransaction(wallet, plan[0]!, BLOCKHASH);
  tx.serializeMessage();
  assert.deepEqual(tx.signatures.map((s) => s.publicKey.toBase58()), [WALLET, NODE]);
  const back = Transaction.from(Uint8Array.from(Buffer.from(b64(tx), "base64")));
  assert.deepEqual(back.instructions.map((i) => Buffer.from(i.data as unknown as Uint8Array).toString("hex")), plan[0]!.instructions.map((i) => Buffer.from(i.data).toString("hex")));
  assert.deepEqual(back.instructions.map((i) => i.keys.map((k) => k.pubkey.toBase58())), plan[0]!.instructions.map((i) => i.keys.map((k) => k.pubkey)));
});

test("each transaction says what it moves", () => {
  assert.match(describeTx(plan[0]!, { stake: 10_000_000n, coin: "CUSP USDC" }).does, /moves 10(\.00)? CUSP USDC from your wallet into your stake, and lets this node sign/);
  assert.match(describeTx(plan[1]!).does, /prices for qwen\/qwen3-8b\. Moves no USDC/);
  const fresh = new ProviderTxBuilder(WALLET).plan({ offers: [{ ...offer, model: "ada/tiny-27b", newModel: true }] })[0]!;
  assert.match(describeTx(fresh).does, /Puts ada\/tiny-27b on chain under your name, with the fingerprint of the file, and publishes your prices/);
  assert.match(describeTx(new ProviderTxBuilder(WALLET).closeOfferTx("m", "12".repeat(32))).does, /off the market/);
});

test("pasted CLI output: this wallet's provider transactions are taken, anything else is not", () => {
  const signed = walletTransaction(wallet, plan[0]!, BLOCKHASH);
  signed.serializeMessage();
  signed.addSignature(new PublicKey(NODE), new Uint8Array(64).fill(9));
  const printed = `provider ${WALLET}\n  register_provider: unsigned, sign with your wallet and send:\n    ${b64(signed)}\n  upsert_offer: unsigned, sign with your wallet and send:\n    ${b64(walletTransaction(wallet, plan[1]!, BLOCKHASH))}\nor sign in the app: https://cusp.fi/app/provider?provider=${WALLET}&node=${NODE}#next-steps`;
  const out = pastedTransactions(printed, WALLET);
  assert.equal(out.length, 2);
  assert.equal(b64(out[0]!), b64(signed), "the node's signature survives");
  assert.throws(() => pastedTransactions("hello", WALLET), /No transaction/);
  assert.throws(() => pastedTransactions(b64(signed).slice(0, 400), WALLET), /complete/);
  assert.throws(() => pastedTransactions(b64(signed), NODE), /another wallet/);

  const raw = walletTransaction(wallet, { ...plan[0]!, instructions: [...plan[0]!.instructions, { programId: SystemProgram.programId.toBase58(), data: new Uint8Array(12).fill(2), keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }] }] } as ProviderTx, BLOCKHASH);
  assert.throws(() => pastedTransactions(b64(raw), WALLET), /not a CUSP provider transaction/);
});
