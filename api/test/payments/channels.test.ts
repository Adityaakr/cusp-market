import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { encodeBase58 } from "@cusp/sdk/base58";

import {
  channelAddress,
  decodeChannel,
  distributeIx,
  eventAuthority,
  openIx,
  requestCloseIx,
  sealIx,
  settleAndSealIxs,
  settleIxs,
  splitsHash,
  topUpIx,
  TREASURY_OWNER,
  withdrawPayerIx,
} from "../../src/payments/channels";
import { associatedTokenAddress, buildTransaction, compileLegacyMessage, findProgramAddress, keySigner, transactionSize, type Instruction } from "../../src/payments/solana";
import type { ChannelVoucher } from "../../src/payments/types";

/** Produced by sdk/src/payment-channels.ts (web3.js) for the same inputs; see the generator in the commit message. */
const sdk = JSON.parse(readFileSync(new URL("./fixtures/payment-channels-sdk.json", import.meta.url), "utf8")) as Record<string, unknown> & { voucher: ChannelVoucher; channel: string };

const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const asJson = (ix: Instruction) => ({ programId: ix.programId, data: hex(ix.data), keys: ix.keys });
const signer = sdk.voucher.signer;
const seeds = { payer: k(1), payee: k(2), mint: k(3), authorizedSigner: signer, salt: 42n, openSlot: 123456n };
const splits = [{ recipient: k(4), bps: 10000 }];
const state = { payer: k(1), payee: k(2), rentPayer: k(2), mint: k(3) };

test("addresses match web3.js and the SDK", () => {
  assert.equal(channelAddress(seeds)[0], sdk.channel);
  assert.equal(eventAuthority(), sdk.eventAuthority);
  for (const [seedsIn, program] of [
    [[Buffer.from("x")], k(9)],
    [[new Uint8Array(32).fill(5), Buffer.from("vault")], "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX"],
  ] as const) {
    const [mine, bump] = findProgramAddress(seedsIn.map((s) => Uint8Array.from(s)), program);
    const [theirs, theirBump] = PublicKey.findProgramAddressSync(seedsIn.map((s) => Buffer.from(s)), new PublicKey(program));
    assert.equal(mine, theirs.toBase58());
    assert.equal(bump, theirBump);
  }
  // ATA derivation, against web3.js's own PDA search.
  const ata = PublicKey.findProgramAddressSync(
    [new PublicKey(k(1)).toBuffer(), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(), new PublicKey(k(3)).toBuffer()],
    new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
  )[0];
  assert.equal(associatedTokenAddress(k(3), k(1)), ata.toBase58());
});

test("every instruction matches the SDK byte for byte", () => {
  const v = sdk.voucher;
  assert.deepEqual(asJson(openIx({ ...seeds, rentPayer: k(2), deposit: 5_000_000n, gracePeriod: 3600, splits }).ix), sdk.open);
  assert.deepEqual(settleIxs(v).map(asJson), sdk.settle);
  assert.deepEqual(settleAndSealIxs(sdk.channel, k(2), v).map(asJson), sdk.settleAndSeal);
  assert.deepEqual(settleAndSealIxs(sdk.channel, k(2), null).map(asJson), sdk.sealNoVoucher);
  assert.deepEqual(asJson(distributeIx({ channel: sdk.channel, state, splits, treasuryOwner: TREASURY_OWNER.mainnet })), sdk.distribute);
  assert.deepEqual(asJson(topUpIx(sdk.channel, k(1), k(3), 1_000_000n)), sdk.topUp);
  assert.deepEqual(asJson(requestCloseIx(sdk.channel, k(1))), sdk.requestClose);
  assert.deepEqual(asJson(sealIx(sdk.channel)), sdk.seal);
  assert.deepEqual(asJson(withdrawPayerIx(sdk.channel, k(1), k(3))), sdk.withdrawPayer);
  assert.equal(hex(splitsHash(splits)), sdk.splitsHash);
});

test("legacy messages and signed transactions match web3.js", async () => {
  const payer = Keypair.fromSeed(new Uint8Array(32).fill(11));
  const co = Keypair.fromSeed(new Uint8Array(32).fill(12));
  const blockhash = k(13);
  const ixs: Instruction[] = [
    ...settleIxs(sdk.voucher),
    ...settleAndSealIxs(sdk.channel, co.publicKey.toBase58(), sdk.voucher),
    distributeIx({ channel: sdk.channel, state, splits, treasuryOwner: TREASURY_OWNER.devnet }),
    { programId: SystemProgram.programId.toBase58(), keys: [{ pubkey: payer.publicKey.toBase58(), isSigner: true, isWritable: true }, { pubkey: k(30), isSigner: false, isWritable: true }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) },
  ];
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash });
  for (const ix of ixs) tx.add(new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((m) => ({ ...m, pubkey: new PublicKey(m.pubkey) })), data: Buffer.from(ix.data) }));
  // Key order inside a signer/writable group is free (web3.js sorts it alphabetically), so compare what the
  // runtime sees: web3.js parses our wire bytes, every signature verifies, and the instructions are the same.
  const mine = await buildTransaction(keySigner(payer.secretKey), ixs, blockhash, [keySigner(co.secretKey)]);
  const parsed = Transaction.from(Buffer.from(mine.wire));
  assert.ok(parsed.verifySignatures(), "web3.js verifies both signatures");
  assert.equal(parsed.feePayer?.toBase58(), payer.publicKey.toBase58());
  assert.equal(parsed.recentBlockhash, blockhash);
  const norm = (t: Transaction) => t.instructions.map((ix) => ({ p: ix.programId.toBase58(), d: hex(ix.data), k: ix.keys.map((m) => `${m.pubkey.toBase58()}:${m.isSigner ? "s" : ""}${m.isWritable ? "w" : ""}`) }));
  assert.deepEqual(norm(parsed), norm(tx));
  assert.equal(compileLegacyMessage(payer.publicKey.toBase58(), ixs, blockhash).bytes.length, tx.serializeMessage().length);
  tx.sign(payer, co);
  assert.equal(mine.wire.length, tx.serialize().length);
  assert.equal(transactionSize(payer.publicKey.toBase58(), ixs), tx.serialize().length);
});

test("a missing signer is refused before anything is sent", async () => {
  const payer = keySigner(new Uint8Array(32).fill(1));
  await assert.rejects(buildTransaction(payer, settleAndSealIxs(sdk.channel, k(2), null), k(13)), /needs a signature from/);
});

test("decodeChannel reads the 256-byte account", () => {
  const data = new Uint8Array(256);
  const v = new DataView(data.buffer);
  data[0] = 1;
  data[3] = 2;
  v.setBigUint64(12, 5_000_000n, true);
  v.setBigUint64(20, 777n, true);
  v.setUint32(52, 3600, true);
  data.set(new Uint8Array(32).fill(1), 88);
  const ch = decodeChannel(data);
  assert.equal(ch.status, "closing");
  assert.equal(ch.deposit, 5_000_000n);
  assert.equal(ch.settled, 777n);
  assert.equal(ch.gracePeriod, 3600);
  assert.equal(ch.payer, k(1));
  data[0] = 2;
  assert.throws(() => decodeChannel(data), /not a Channel/);
});
