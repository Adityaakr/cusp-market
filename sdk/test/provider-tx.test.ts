/** The hand-encoded provider transactions against the program's Anchor client, account by account and byte by byte. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";

import { CIRCLE_DEVNET_USDC_MINT, CUSP_V2_PROGRAM_ID, CuspProgramClient, CuspV2Pdas, DEVNET_TEST_USDC_MINT } from "../src/program";
import idl from "../src/program/idl/cusp.json" with { type: "json" };
import { CUSP_PROGRAM, MAX_TRANSACTION_BYTES, modelEntry, PROVIDER_INSTRUCTIONS, providerAccount, ProviderTxBuilder, SETTLEMENT_MINT, STAKE_COINS, transactionBytes, type Ix, type OfferSpec } from "../src/provider-tx";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const wallet = key(1);
const node = key(2);
const ROOT = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const spec: OfferSpec = { model: "qwen/qwen3-8b", manifestRoot: ROOT, priceIn: 50_000n, priceOut: 200_000n, priceCached: 25_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "int4", supports: { tools: true, json: false, reasoning: true } };
const b = new ProviderTxBuilder(wallet.toBase58());

function anchor(mint = DEVNET_TEST_USDC_MINT, programId = CUSP_V2_PROGRAM_ID) {
  const c = new CuspProgramClient(new Connection("http://127.0.0.1:1"), programId);
  Object.assign(c, { usdcMint: async () => mint, stakeMintOf: async () => mint });
  return c;
}
const same = (mine: Ix, theirs: TransactionInstruction) =>
  assert.deepEqual({ ...mine, data: Buffer.from(mine.data).toString("hex") }, { programId: theirs.programId.toBase58(), keys: theirs.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(theirs.data).toString("hex") });

test("constants match the program client and its IDL", () => {
  assert.equal(CUSP_PROGRAM, CUSP_V2_PROGRAM_ID.toBase58());
  assert.equal(SETTLEMENT_MINT, DEVNET_TEST_USDC_MINT.toBase58());
  assert.equal(STAKE_COINS[1].mint, CIRCLE_DEVNET_USDC_MINT.toBase58());
  for (const [name, d] of Object.entries(PROVIDER_INSTRUCTIONS)) assert.equal(d, Buffer.from(idl.instructions.find((i) => i.name === name)!.discriminator).toString("hex"), name);
  const pdas = new CuspV2Pdas();
  assert.equal(modelEntry(ROOT), pdas.model(ROOT).toBase58());
  assert.equal(providerAccount(wallet.toBase58()), pdas.provider(wallet).toBase58());
});

test("every instruction matches the Anchor client", async () => {
  const c = anchor();
  same(b.registerProvider({ name: "my node é", stake: 10_000_000n }), await c.registerProvider(wallet, { name: "my node é", stake: 10_000_000n }));
  same(b.registerProvider({ name: "n", stake: 12_500_000n, mint: STAKE_COINS[1].mint }), await c.registerProvider(wallet, { name: "n", stake: 12_500_000n, stakeMint: CIRCLE_DEVNET_USDC_MINT }));
  same(b.addReceiptKey(node.toBase58()), await c.addReceiptKey(wallet, node));
  same(b.upsertOffer(spec), await c.upsertOffer(wallet, ROOT, { priceIn: 50_000n, priceOut: 200_000n, priceCached: 25_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "int4", flags: 8 | 1 | 4 }));
  same(b.closeOffer(ROOT), await c.closeOffer(wallet, ROOT));
  same(b.addStake({ amount: 5_000_000n }), await c.addStake(wallet, 5_000_000n));
  const community = { model: "ada/my-model-27b", manifestRoot: "ab".repeat(32), quantization: "Q4_K_M" };
  same(b.registerCommunityModel(community), await c.registerModel(wallet, { manifestRoot: community.manifestRoot, slug: community.model, hfRepo: "community", hfCommit: "0".repeat(40), weightsRoot: community.manifestRoot, licenceClass: 0, quantization: "Q4_K_M", baseManifest: null }));
});

test("a new community model's entry lands in front of its offer, in the same transaction", () => {
  const o = { ...spec, model: "ada/my-model-27b", manifestRoot: "ab".repeat(32), quantization: "Q4_K_M", newModel: true };
  const [t, ...rest] = b.plan({ offers: [o] });
  assert.equal(rest.length, 0);
  assert.deepEqual(t!.instructions.map((i) => Buffer.from(i.data.subarray(0, 8)).toString("hex")), [PROVIDER_INSTRUCTIONS.register_model, PROVIDER_INSTRUCTIONS.upsert_offer]);
  assert.ok(transactionBytes(wallet.toBase58(), t!.instructions) <= MAX_TRANSACTION_BYTES);
});

test("another program id and settlement mint (a local validator) change every address", async () => {
  const mint = key(7);
  const program = key(8);
  const local = new ProviderTxBuilder(wallet.toBase58(), program.toBase58(), mint.toBase58());
  const c = anchor(mint, program);
  same(local.registerProvider({ name: "n", stake: 10_000_000n }), await c.registerProvider(wallet, { name: "n", stake: 10_000_000n }));
  same(local.addStake({ amount: 1n }), await c.addStake(wallet, 1n));
});

test("the plan: registration first with the node's key, then offers packed under the size limit", () => {
  const register = { name: "n".repeat(48), stake: 10_000_000n };
  const one = b.plan({ register, receiptKey: node.toBase58(), offers: [spec] });
  assert.deepEqual(one.map((t) => [t.kind, t.instructions.length, t.receiptKey, t.models]), [["register", 2, node.toBase58(), []], ["offers", 1, null, ["qwen/qwen3-8b"]]]);
  assert.deepEqual(b.plan({ receiptKey: node.toBase58() }).map((t) => t.kind), ["add_key"]);
  assert.deepEqual(b.plan({ addStake: { amount: 1n }, offers: [spec] }).map((t) => t.kind), ["add_stake", "offers"]);
  assert.deepEqual(b.plan({}), []);
  const offers = Array.from({ length: 12 }, (_, i) => ({ ...spec, model: `m${i}`, manifestRoot: i.toString(16).padStart(2, "0").repeat(32) }));
  const many = b.plan({ offers });
  assert.ok(many.length > 1 && many.length < 12);
  assert.deepEqual(many.flatMap((t) => t.models), offers.map((o) => o.model));
  for (const t of [...one, ...many]) {
    const tx = new Transaction().add(...t.instructions.map((i) => new TransactionInstruction({ programId: new PublicKey(i.programId), data: Buffer.from(i.data), keys: i.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })) })));
    tx.feePayer = wallet;
    tx.recentBlockhash = PublicKey.default.toBase58();
    const size = tx.serialize({ requireAllSignatures: false }).length;
    assert.equal(transactionBytes(wallet.toBase58(), t.instructions), size);
    assert.ok(size <= MAX_TRANSACTION_BYTES);
  }
});

test("bad input is refused before anything is signed", () => {
  assert.throws(() => b.upsertOffer({ ...spec, priceCached: 50_001n }), /cached-token price/);
  assert.throws(() => b.upsertOffer({ ...spec, manifestRoot: "abcd" }), /64 hex/);
});
