import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Keypair, PublicKey } from "@solana/web3.js";

import { newSigningKey } from "../src/index";
import {
  decodePcChannel,
  distributeIx,
  EMPTY_SPLITS_HASH,
  encodeSplits,
  openIx,
  PAYMENT_CHANNELS_PROGRAM_ID,
  pcChannelPda,
  pcErrorCode,
  PcChannelStatus,
  pcVoucherPayload,
  settleAndSealIxs,
  settleIxs,
  signPcVoucher,
  verifyPcVoucher,
} from "../src/payment-channels";

interface Fixture {
  context_slot: number;
  accounts: Record<string, { pubkey: string; owner: string; data_base64: string }>;
}
const fixture: Fixture = JSON.parse(readFileSync(new URL("./fixtures/mainnet-payment-channels.json", import.meta.url), "utf8"));

test("decodes real mainnet channel accounts, and their seeds re-derive their addresses", () => {
  assert.ok(Object.keys(fixture.accounts).length >= 3);
  for (const [name, a] of Object.entries(fixture.accounts)) {
    assert.equal(a.owner, PAYMENT_CHANNELS_PROGRAM_ID.toBase58(), name);
    const ch = decodePcChannel(Buffer.from(a.data_base64, "base64"));
    assert.equal(ch.version, 1, name);
    assert.ok(ch.settled <= ch.deposit, `${name}: settled <= deposit`);
    assert.ok(ch.payoutWatermark <= ch.settled, `${name}: payout watermark <= settled`);
    assert.ok(ch.gracePeriod > 0, `${name}: grace is non-zero`);
    // The strongest layout check: every seed comes out of the decoded bytes, and the PDA and bump must match.
    const [pda, bump] = pcChannelPda(ch);
    assert.equal(pda.toBase58(), a.pubkey, `${name}: PDA from decoded seeds`);
    assert.equal(bump, ch.bump, `${name}: bump`);
  }
  const statuses = Object.values(fixture.accounts).map((a) => decodePcChannel(Buffer.from(a.data_base64, "base64")).status);
  assert.ok(statuses.includes(PcChannelStatus.Open));
  assert.ok(statuses.includes(PcChannelStatus.Sealed) || statuses.includes(PcChannelStatus.Distributed));
  const empty = decodePcChannel(Buffer.from(fixture.accounts["open-empty-splits"].data_base64, "base64"));
  assert.deepEqual(Buffer.from(empty.distributionHash), Buffer.from(EMPTY_SPLITS_HASH));
});

test("rejects accounts that are not 256-byte Channel accounts", () => {
  assert.throws(() => decodePcChannel(new Uint8Array(255)), /255 bytes/);
  const tomb = new Uint8Array(256);
  tomb[0] = 2;
  assert.throws(() => decodePcChannel(tomb), /not a Channel/);
});

test("the empty splits preimage is a zero u32 count, and entries are 34 bytes", () => {
  assert.deepEqual(Buffer.from(encodeSplits([])), Buffer.from([0, 0, 0, 0]));
  assert.equal(Buffer.from(EMPTY_SPLITS_HASH).toString("hex"), "df3f619804a92fdb4057192dc43dd748ea778adc52bc498ce80524c014b81119");
  const r = Keypair.generate().publicKey;
  const enc = encodeSplits([{ recipient: r, bps: 250 }]);
  assert.equal(enc.length, 4 + 34);
  assert.equal(enc[0], 1);
  assert.deepEqual(Buffer.from(enc.subarray(4, 36)), r.toBuffer());
  assert.equal(Buffer.from(enc).readUInt16LE(36), 250);
});

test("vouchers are the program's 50-byte payload, signed with ed25519", () => {
  const key = newSigningKey();
  const channel = Keypair.generate().publicKey;
  const p = pcVoucherPayload(channel, 1_234_567n, 1_900_000_000n);
  assert.equal(p.length, 50);
  assert.deepEqual([p[0], p[1]], [0x56, 0x01]);
  assert.deepEqual(Buffer.from(p.subarray(2, 34)), channel.toBuffer());
  assert.equal(Buffer.from(p).readBigUInt64LE(34), 1_234_567n);
  assert.equal(Buffer.from(p).readBigInt64LE(42), 1_900_000_000n);
  const v = signPcVoucher(key, channel, 42n);
  assert.ok(verifyPcVoucher(v));
  assert.ok(!verifyPcVoucher({ ...v, cumulative: "43" }));
  assert.ok(!verifyPcVoucher({ ...v, signer: Keypair.generate().publicKey.toBase58() }));
  assert.ok(!verifyPcVoucher({ ...v, signature: "zz" }));
});

test("settle carries the canonical 162-byte Ed25519 instruction immediately before it", () => {
  const key = newSigningKey();
  const channel = Keypair.generate().publicKey;
  const [verifyIx, settle] = settleIxs(signPcVoucher(key, channel, 10n));
  assert.equal(verifyIx.data.length, 162);
  const d = verifyIx.data;
  assert.equal(d[0], 1, "one signature");
  assert.equal(d[1], 0, "padding");
  // signature_offset 48, pubkey_offset 16, message_offset 112, size 50, all instruction indexes u16::MAX.
  assert.deepEqual([d.readUInt16LE(2), d.readUInt16LE(4), d.readUInt16LE(6), d.readUInt16LE(8), d.readUInt16LE(10), d.readUInt16LE(12), d.readUInt16LE(14)], [48, 0xffff, 16, 0xffff, 112, 50, 0xffff]);
  assert.deepEqual(Buffer.from(d.subarray(16, 48)), key.publicKey.toBuffer());
  assert.deepEqual([...settle.data], [2]);
  assert.ok(settle.keys[0].pubkey.equals(channel) && settle.keys[0].isWritable);

  const sealed = settleAndSealIxs(channel, Keypair.generate().publicKey, null);
  assert.equal(sealed.length, 1);
  assert.deepEqual([...sealed[0].data], [4, 0]);
  assert.ok(sealed[0].keys[0].isSigner, "payee signs settleAndSeal");
});

test("open encodes salt, deposit, grace, open_slot and splits in the documented order", () => {
  const payer = Keypair.generate().publicKey;
  const payee = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const signer = Keypair.generate().publicKey;
  const recipient = Keypair.generate().publicKey;
  const { ix, channel } = openIx({ payer, rentPayer: payer, payee, mint, authorizedSigner: signer, salt: 7n, openSlot: 99n, deposit: 5_000_000n, gracePeriod: 86_400, splits: [{ recipient, bps: 100 }] });
  const d = ix.data;
  assert.equal(d[0], 1);
  assert.equal(d.readBigUInt64LE(1), 7n);
  assert.equal(d.readBigUInt64LE(9), 5_000_000n);
  assert.equal(d.readUInt32LE(17), 86_400);
  assert.equal(d.readBigUInt64LE(21), 99n);
  assert.equal(d.readUInt32LE(29), 1);
  assert.equal(d.length, 1 + 8 + 8 + 4 + 8 + 4 + 34);
  assert.equal(ix.keys.length, 14);
  assert.ok(ix.keys[5].pubkey.equals(channel));
  assert.ok(channel.equals(pcChannelPda({ payer, payee, mint, authorizedSigner: signer, salt: 7n, openSlot: 99n })[0]));

  const dist = distributeIx({ channel, state: { payer, payee, rentPayer: payer, mint }, splits: [{ recipient, bps: 100 }] });
  assert.equal(dist.keys.length, 11 + 1, "11 fixed accounts plus one recipient ATA");
});

test("pcErrorCode reads custom program errors from either error shape", () => {
  assert.equal(pcErrorCode(new Error("failed: custom program error: 0x899")), 2201);
  assert.equal(pcErrorCode('{"InstructionError":[1,{"Custom":237}]}'), 237);
  assert.equal(pcErrorCode(new Error("blockhash not found")), null);
  assert.ok(PublicKey.isOnCurve(Keypair.generate().publicKey.toBytes()));
});
