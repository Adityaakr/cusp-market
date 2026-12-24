/**
 * Offline checks of the program v2 client: leaf bytes, roots and proofs against the verifier's vectors (the same file
 * `protocol/programs/cusp/tests/vectors.rs` checks the program against), PDAs, instruction encoding and packing.
 *
 *   npx tsx --test src/program/program.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Connection, Keypair, PublicKey } from "@solana/web3.js";

import { CuspProgramClient, packTransactions, programError } from "./client";
import { CUSP_V2_PROGRAM_ID, DEVNET_PARAMS, OFFER_STREAMING, OFFER_TOOLS } from "./constants";
import { leafHash, merkleProof, merkleRoot, receiptLeafBytes, scoreLeafBytes, usageLeafBytes, verifyProof } from "./merkle";
import { CuspV2Pdas, rootBytes } from "./pda";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const vectors = JSON.parse(readFileSync(new URL("../../../verifier/test/score-vectors.json", import.meta.url), "utf8"));

test("score leaves, root and proofs match the verifier's vectors", () => {
  const leaves: Uint8Array[] = [];
  for (const v of vectors.scoreTree.leaves) {
    const l = v.leaf;
    const bytes = scoreLeafBytes(l.epoch, {
      provider: new PublicKey(l.provider),
      manifestRoot: l.manifestRoot,
      scoreBps: l.scoreBps,
      rBps: l.rBps,
      vBps: l.vBps,
      lBps: l.lBps,
      tBps: l.tBps,
      nEffective: l.n,
    });
    assert.equal(hex(bytes), v.bytes);
    assert.equal(hex(leafHash(bytes)), v.hash);
    leaves.push(bytes);
  }
  const root = merkleRoot(leaves);
  assert.equal(hex(root), vectors.scoreTree.root);
  vectors.scoreTree.leaves.forEach((v: { proof: string[] }, i: number) => {
    const proof = merkleProof(leaves, leaves[i]);
    assert.deepEqual(proof.map(hex), v.proof);
    assert.ok(verifyProof(root, leaves[i], proof));
  });
  const forged = Uint8Array.from(Buffer.from(vectors.scoreTree.forged.bytes ?? vectors.scoreTree.leaves[0].bytes, "hex"));
  forged[forged.length - 5] ^= 1;
  assert.ok(!verifyProof(root, forged, merkleProof(leaves, leaves[0])));
});

test("usage and receipt leaves match the verifier's vectors", () => {
  const leaves = vectors.usageTree.leaves.map((v: { leaf: { manifestRoot: string; epoch: number; amountMicro: string }; bytes: string }) => {
    const bytes = usageLeafBytes(v.leaf.manifestRoot, v.leaf.epoch, BigInt(v.leaf.amountMicro));
    assert.equal(hex(bytes), v.bytes);
    return bytes;
  });
  assert.equal(hex(merkleRoot(leaves)), vectors.usageTree.root);
  const r = receiptLeafBytes(vectors.receiptLeaf.receiptHash);
  assert.equal(hex(r), vectors.receiptLeaf.bytes);
  assert.equal(hex(leafHash(r)), vectors.receiptLeaf.hash);
});

test("PDAs follow the program's seeds", () => {
  const p = new CuspV2Pdas();
  const a = Keypair.generate().publicKey;
  const root = "ab".repeat(32);
  const find = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, CUSP_V2_PROGRAM_ID)[0];
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.ok(p.config().equals(find([enc("config")])));
  assert.ok(p.provider(a).equals(find([enc("provider"), a.toBytes()])));
  assert.ok(p.offer(a, root).equals(find([enc("offer"), a.toBytes(), rootBytes(root)])));
  assert.ok(p.anchor("score", 20811).equals(find([enc("anchor"), Uint8Array.of(2), Uint8Array.from([0x4b, 0x51, 0, 0, 0, 0, 0, 0])])));
  assert.equal(p.config().toBase58(), "8i3Jmzrzj74S2LgVCUqUouaPbRgKqxxCQ2M8ynBNPF6R", "the devnet config address");
  assert.throws(() => rootBytes("00"));
});

test("builders encode instructions and onboarding packs into few transactions", async () => {
  const client = new CuspProgramClient(new Connection("http://127.0.0.1:1"));
  const authority = Keypair.generate().publicKey;
  const key = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  (client as unknown as { mint: PublicKey }).mint = mint;

  const ix = await client.addReceiptKey(authority, key);
  assert.ok(ix.programId.equals(CUSP_V2_PROGRAM_ID));
  assert.deepEqual(
    ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()),
    [authority.toBase58(), key.toBase58()],
    "the receipt key co-signs",
  );

  const terms = { priceIn: 100_000n, priceOut: 400_000n, priceCached: 50_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "bf16", flags: OFFER_TOOLS | OFFER_STREAMING };
  const offers = Array.from({ length: 5 }, (_, i) => ({ manifestRoot: new Uint8Array(32).fill(i + 1), terms }));
  const txs = await client.providerOnboarding({ authority, receiptKey: key, name: "node-1", manifestUri: "https://example.com/node.json", stake: DEVNET_PARAMS.minStake, offers });
  assert.ok(txs.length >= 2 && txs.length <= 4, `${txs.length} transactions`);
  assert.equal(txs[0].instructions.length >= 2, true, "register and key travel together");
  assert.equal(txs.flatMap((t) => t.instructions).length, 7);

  const big = await Promise.all(Array.from({ length: 12 }, () => client.addReceiptKey(authority, Keypair.generate().publicKey)));
  assert.throws(() => packTransactions(authority, [big]), /does not fit/);
  assert.deepEqual(programError(["Program log: AnchorError occurred. Error Code: StakeTooSmall. Error Number: 6011. Error Message: Stake is below the protocol minimum."]), {
    name: "StakeTooSmall",
    message: "Stake is below the protocol minimum",
  });
});
