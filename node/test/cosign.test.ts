/** What the receipt key agrees to sign for the dashboard: this node's own registration and nothing else. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

import { ProviderTxBuilder, type Ix, type OfferSpec } from "@cusp/sdk/provider-tx";
import { verifyDetached } from "@cusp/sdk/receipt-v1";

import { cosign, parseMessage, refuse } from "../src/cosign";
import { dashboardUrl, nextSteps } from "../src/dashboard";
import { keyFromSeed } from "../src/keys";

const wallet = Keypair.fromSeed(new Uint8Array(32).fill(1)).publicKey;
const other = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey;
const nodeKey = keyFromSeed(new Uint8Array(32).fill(2));
const receipt = new PublicKey(nodeKey.publicKey);
const provider = wallet.toBase58();
const ROOT = "12".repeat(32);
const offer: OfferSpec = { model: "m", manifestRoot: ROOT, priceIn: 50_000n, priceOut: 200_000n, priceCached: 25_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "int4", supports: { tools: true, json: true, reasoning: false } };
const b = new ProviderTxBuilder(provider);
const theirs = new ProviderTxBuilder(other.toBase58());
const reg = b.registerProvider({ name: "my node", stake: 10_000_000n });
const add = b.addReceiptKey(nodeKey.publicKey);

const entry = b.registerCommunityModel({ model: "ada/m", manifestRoot: ROOT, quantization: "Q4_K_M" });

const web3 = (i: Ix | TransactionInstruction) => (i instanceof TransactionInstruction ? i : new TransactionInstruction({ programId: new PublicKey(i.programId), data: Buffer.from(i.data), keys: i.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })) }));
function message(ixs: (Ix | TransactionInstruction)[], feePayer = wallet): Uint8Array {
  const tx = new Transaction().add(...ixs.map(web3));
  tx.feePayer = feePayer;
  tx.recentBlockhash = PublicKey.default.toBase58();
  return new Uint8Array(tx.serializeMessage());
}
const ask = (m: Uint8Array) => cosign({ t: "cosign", id: "1", message: Buffer.from(m).toString("base64") }, provider, nodeKey);

test("signs this node's registration, with or without offers, a community model's entry and compute budget", () => {
  for (const ixs of [[reg, add], [add], [reg, add, b.upsertOffer(offer)], [reg, add, entry, b.upsertOffer(offer)], [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), reg, add]]) {
    const m = message(ixs);
    const r = ask(m);
    assert.equal(r.error, undefined);
    assert.ok(verifyDetached(nodeKey.publicKey, m, r.signature!));
  }
});

test("refuses everything else", () => {
  const transfer = SystemProgram.transfer({ fromPubkey: wallet, toPubkey: other, lamports: 1 });
  const drain = SystemProgram.transfer({ fromPubkey: receipt, toPubkey: other, lamports: 1 });
  const cases: [string, Uint8Array, RegExp][] = [
    ["another program", message([add, transfer]), /another program/],
    ["spending the receipt key", message([add, drain]), /read-only/],
    ["another wallet's provider", message([theirs.addReceiptKey(nodeKey.publicKey)], other), /fee payer/],
    ["another provider beside this one", message([add, theirs.upsertOffer(offer)]), /signers/],
    ["a model another wallet lists", message([add, theirs.registerCommunityModel({ model: "ada/m", manifestRoot: ROOT, quantization: "Q4_K_M" })]), /signers/],
    ["another key", message([b.addReceiptKey(other.toBase58())]), /signers/],
    ["no receipt key at all", message([reg]), /signers/],
    ["the key added twice", message([add, add]), /exactly once/],
    ["closing an offer", message([add, b.closeOffer(ROOT)]), /not part of a registration/],
    ["moving stake", message([add, b.addStake({ amount: 1n })]), /not part of a registration/],
    ["only a compute budget", message([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 })]), /signers/],
  ];
  for (const [name, m, why] of cases) {
    const r = ask(m);
    assert.equal(r.signature, null, name);
    assert.match(r.error!, why, name);
  }
});

test("refuses malformed bytes and other kinds of message", () => {
  const good = message([add]);
  const why = (m: Uint8Array) => refuse(m, provider, nodeKey.publicKey)!;
  assert.equal(why(good), null);
  for (let n = 0; n < good.length; n++) assert.ok(why(good.subarray(0, n)), `cut to ${n} bytes`);
  assert.match(why(Uint8Array.from([...good, 0])), /trailing/);
  assert.match(why(Uint8Array.from([0x80, ...good])), /not a legacy/);
  assert.match(why(new Uint8Array(2000)), /larger/);
  assert.ok(why(new TextEncoder().encode('cusp.receipt.v1 {"model":"x"}')));
  assert.match(cosign({ t: "cosign", id: "1", message: "not base64!" }, provider, nodeKey).error!, /base64/);
  assert.match(cosign({ t: "cosign", id: "1", message: 7 as never }, provider, nodeKey).error!, /base64/);
  assert.deepEqual(parseMessage(good).signers, [provider, nodeKey.publicKey]);
});

test("the CLI's next step is the dashboard for CUSP's gateway, and the command elsewhere", () => {
  const cusp = { api: "https://api.cusp.fi", provider };
  const local = { ...cusp, api: "http://127.0.0.1:8787" };
  assert.equal(dashboardUrl(cusp, nodeKey.publicKey), `https://cusp.fi/app/provider?provider=${provider}&node=${nodeKey.publicKey}#next-steps`);
  assert.equal(dashboardUrl(cusp, null, "prices"), `https://cusp.fi/app/provider/nodes?provider=${provider}#prices`);
  assert.equal(dashboardUrl(local), null);
  assert.equal(dashboardUrl(local, null, "register", "http://localhost:3000/"), `http://localhost:3000/app/provider?provider=${provider}#next-steps`);
  assert.match(nextSteps(local), /^cusp-node register --stake 10/);
});
