/**
 * Devnet integration test for the program v2 client: a fresh provider registers with stake, a receipt key and an
 * offer, then reprices it, all through `CuspProgramClient`. Skipped unless CUSP_IT_PAYER names a funded devnet
 * keypair file. The payer funds the provider with SOL and stake: it mints the settlement mint when it is the mint
 * authority, otherwise it transfers from its own token account.
 *
 *   CUSP_IT_PAYER=/path/to/payer.json npx tsx --test src/program/program.devnet.test.ts
 *
 * Optional: CUSP_IT_RPC (default the public devnet RPC), CUSP_IT_OUT (a JSON file for the signatures).
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

import { sha256 } from "@noble/hashes/sha256";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMint,
} from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction, type Connection } from "@solana/web3.js";

import { connect } from "./cli";
import { CuspProgramClient, programError, type OfferTerms } from "./client";
import { DEVNET_RPC, LICENCE, OFFER_STREAMING, OFFER_TOOLS } from "./constants";

const payerPath = process.env.CUSP_IT_PAYER;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** A test model entry, so the offer has a registered build to point at. */
const TEST_ROOT = hex(sha256(new TextEncoder().encode("cusp.itest.stub-model.v1")));
const TEST_MODEL = {
  manifestRoot: TEST_ROOT,
  slug: "cusp-test/stub-model",
  hfRepo: "cusp-test/stub-model",
  hfCommit: "0".repeat(40),
  weightsRoot: TEST_ROOT,
  licenceClass: LICENCE.permissive,
  quantization: "stub",
};

async function send(connection: Connection, tx: Transaction, signers: Keypair[]): Promise<string> {
  try {
    return await sendAndConfirmTransaction(connection, tx, signers, { commitment: "confirmed" });
  } catch (e) {
    const logs = (e as { logs?: string[] }).logs ?? (e as { transactionLogs?: string[] }).transactionLogs;
    const pe = programError(logs);
    throw pe ? new Error(`${pe.name}: ${pe.message}`) : e;
  }
}

test("devnet: a provider registers with stake, a receipt key and an offer", { skip: !payerPath && "set CUSP_IT_PAYER to run on devnet", timeout: 180_000 }, async () => {
  const connection = await connect(process.env.CUSP_IT_RPC ?? DEVNET_RPC);
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath!, "utf8"))));
  const client = new CuspProgramClient(connection);
  const config = await client.fetchConfig();
  const mint = await getMint(connection, config.usdcMint);
  const sigs: Record<string, string> = {};

  if (!(await client.fetchModel(TEST_ROOT))) {
    sigs.registerModel = await send(connection, new Transaction().add(await client.registerModel(payer.publicKey, TEST_MODEL)), [payer]);
  }

  // A fresh provider wallet with SOL for rent and the minimum stake.
  const provider = Keypair.generate();
  const receiptKey = Keypair.generate();
  const providerUsdc = getAssociatedTokenAddressSync(config.usdcMint, provider.publicKey);
  const fund = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: provider.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL }),
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, providerUsdc, provider.publicKey, config.usdcMint),
  );
  if (mint.mintAuthority?.equals(payer.publicKey)) {
    fund.add(createMintToInstruction(config.usdcMint, providerUsdc, payer.publicKey, config.minStake));
  } else {
    const payerUsdc = getAssociatedTokenAddressSync(config.usdcMint, payer.publicKey);
    fund.add(createTransferCheckedInstruction(payerUsdc, config.usdcMint, providerUsdc, payer.publicKey, config.minStake, mint.decimals));
  }
  sigs.fund = await send(connection, fund, [payer]);

  // Below the minimum is refused before anything is written.
  await assert.rejects(
    send(connection, new Transaction().add(await client.registerProvider(provider.publicKey, { name: "too-small", stake: config.minStake - 1n })), [provider]),
    /StakeTooSmall/,
  );

  const terms: OfferTerms = { priceIn: 60_000n, priceOut: 240_000n, priceCached: 30_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "stub", flags: OFFER_TOOLS | OFFER_STREAMING };
  const txs = await client.providerOnboarding({
    authority: provider.publicKey,
    receiptKey: receiptKey.publicKey,
    name: "cusp-itest",
    manifestUri: "https://example.com/.well-known/cusp-node.json",
    stake: config.minStake,
    offers: [{ manifestRoot: TEST_ROOT, terms }],
  });
  for (const [i, tx] of txs.entries()) {
    const signers = tx.instructions.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(receiptKey.publicKey))) ? [provider, receiptKey] : [provider];
    sigs[`onboard${i}`] = await send(connection, tx, signers);
  }

  const p = await client.fetchProvider(provider.publicKey);
  assert.ok(p);
  assert.equal(p.status, "registered");
  assert.equal(p.stake, config.minStake);
  assert.equal(p.receiptKeys, 1);
  assert.equal(p.offers, 1);
  assert.ok((await client.receiptKeyOwner(receiptKey.publicKey))?.equals(provider.publicKey));
  const o1 = await client.fetchOffer(provider.publicKey, TEST_ROOT);
  assert.equal(o1?.version, 1);
  assert.equal(o1?.priceOut, 240_000n);
  assert.equal(o1?.active, true);

  // Repricing bumps the version.
  sigs.reprice = await send(connection, new Transaction().add(await client.upsertOffer(provider.publicKey, TEST_ROOT, { ...terms, priceOut: 200_000n })), [provider]);
  const o2 = await client.fetchOffer(provider.publicKey, TEST_ROOT);
  assert.equal(o2?.version, 2);
  assert.equal(o2?.priceOut, 200_000n);

  // The same receipt key cannot sign for a second provider.
  const other = Keypair.generate();
  await send(connection, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: other.publicKey, lamports: 0.005 * LAMPORTS_PER_SOL })), [payer]);
  await assert.rejects(send(connection, new Transaction().add(await client.addReceiptKey(other.publicKey, receiptKey.publicKey)), [other, receiptKey]));

  const out = { provider: provider.publicKey.toBase58(), receiptKey: receiptKey.publicKey.toBase58(), offer: o2!.address.toBase58(), model: TEST_ROOT, signatures: sigs };
  console.log(JSON.stringify(out, null, 2));
  if (process.env.CUSP_IT_OUT) writeFileSync(process.env.CUSP_IT_OUT, JSON.stringify(out, null, 2) + "\n");
});
