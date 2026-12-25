import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { d1 } from "./support/d1";
import { anchorEpochIx, ANCHOR_EPOCH_DISCRIMINATOR, anchoredRoot, latestAnchors, leafFile, receiptProof, receiptsRoot, verifyReceiptProof } from "../src/anchor/receipts";

// The program SDK's own tree code, loaded untyped (it is checked under the SDK's tsconfig, not this one).
const sdkMerklePath = "../../sdk/src/program/merkle";
const { merkleRoot, merkleProof, receiptLeafBytes } = (await import(sdkMerklePath)) as {
  merkleRoot(leaves: Uint8Array[]): Uint8Array;
  merkleProof(leaves: Uint8Array[], leaf: Uint8Array): Uint8Array[];
  receiptLeafBytes(h: string): Uint8Array;
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const hashes = Array.from({ length: 7 }, (_, i) => hex(new Uint8Array(32).fill(i * 17 + 3)));

test("receipts tree matches the program SDK's Merkle rules, and proofs verify", () => {
  assert.equal(receiptsRoot(hashes), hex(merkleRoot(hashes.map((h) => receiptLeafBytes(h)))));
  for (const h of hashes) {
    const p = receiptProof(hashes, h)!;
    assert.deepEqual(p, merkleProof(hashes.map((x) => receiptLeafBytes(x)), receiptLeafBytes(h)).map(hex));
    assert.equal(verifyReceiptProof(receiptsRoot(hashes), h, p), true);
  }
  assert.equal(receiptProof(hashes, "ff".repeat(32)), null);
  assert.equal(verifyReceiptProof(receiptsRoot(hashes), hashes[0]!, receiptProof(hashes, hashes[1]!)!), false);
  assert.equal(receiptsRoot([hashes[0]!]), hex(merkleRoot([receiptLeafBytes(hashes[0]!)])));
  assert.equal(leafFile(5, [hashes[1]!, hashes[0]!, hashes[1]!]), leafFile(5, [hashes[0]!, hashes[1]!]), "sorted and deduplicated");
});

test("anchor_epoch instruction: IDL discriminator, account order, Borsh args", () => {
  const idl = JSON.parse(readFileSync(new URL("../../sdk/src/program/idl/cusp.json", import.meta.url), "utf8")) as { instructions: { name: string; discriminator: number[]; accounts: { name: string }[] }[] };
  const ix = idl.instructions.find((i) => i.name === "anchor_epoch")!;
  assert.deepEqual([...ANCHOR_EPOCH_DISCRIMINATOR], ix.discriminator);
  const poster = "93DXBgMAdUxDPM5BeAXVGxQgXycuRYLvQEnBBoNv3CM7";
  const root = receiptsRoot(hashes);
  const built = anchorEpochIx(poster, { kind: 0, epoch: 499_464, root, leavesHash: "ab".repeat(32), uri: "https://x/1.json", count: 7 });
  assert.deepEqual(ix.accounts.map((a) => a.name), ["poster", "config", "anchor", "system_program"]);
  assert.equal(built.keys[0]!.pubkey, poster);
  assert.equal(built.keys[0]!.isSigner && built.keys[0]!.isWritable, true);
  assert.equal(built.keys[2]!.isWritable, true);
  const d = built.data;
  assert.equal(d.length, 8 + 1 + 8 + 32 + 32 + 4 + 16 + 4);
  assert.equal(d[8], 0);
  assert.equal(Buffer.from(d.slice(9, 17)).readBigUInt64LE(), 499_464n);
  assert.equal(hex(d.slice(17, 49)), root);
  assert.equal(Buffer.from(d.slice(81, 85)).readUInt32LE(), 16);
  assert.equal(Buffer.from(d.slice(101, 105)).readUInt32LE(), 7);
  // The account's layout after its discriminator mirrors the args: kind, epoch, root.
  assert.equal(anchoredRoot(Uint8Array.from([...new Uint8Array(8), ...d.slice(8)])), root);
});

test("latest anchors: a daily anchor sits among the hours of its day and is not pushed off the list", async () => {
  const DB = d1();
  const add = DB.prepare("INSERT INTO anchors (kind, epoch, root, count, leaves, posted_at) VALUES (?, ?, 'r', 1, '[]', 0)");
  const day = 20_812;
  for (let h = 0; h < 60; h++) await add.bind("receipts", (day - 1) * 24 + h).run();
  await add.bind("usage", day).run();
  const data = await latestAnchors(DB);
  assert.equal(data.length, 48);
  assert.equal(data[0]!.epoch, (day - 1) * 24 + 59, "latest hour first");
  const at = data.findIndex((a) => a.kind === "usage");
  assert.ok(at > 0, "the daily anchor is listed");
  assert.ok(data[at - 1]!.epoch >= day * 24 && data[at + 1]!.epoch <= day * 24, "between the hours around the start of its day");
});
