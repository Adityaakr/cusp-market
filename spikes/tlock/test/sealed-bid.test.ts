// Offline checks for the K11 spike: the payload codec, the commitment binding and the unlock-round choice.
// The live drand round trip (seal, early refusal, open, tamper) is src/measure.ts; it needs the public drand API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { roundAt, roundTime } from "tlock-js";
import { bidCommitment, bytesToHex } from "../../../sdk/src/crypto";
import { commitmentHex, decodePayload, encodePayload, firstRoundAtOrAfter, PAYLOAD_LEN, PAYLOAD_VERSION, type BidSecret } from "../src/sealed-bid";
import { PublicKey } from "../src/web3";

const bid = (salt = 7): BidSecret => ({
  block: new PublicKey(new Uint8Array(32).fill(1)),
  bidder: new PublicKey(new Uint8Array(32).fill(2)),
  price: 300_000n,
  qty: 2n ** 63n + 5n,
  salt: new Uint8Array(32).fill(salt),
});

test("payload: 113 bytes, round trip, version and length enforced", () => {
  const b = bid();
  const bytes = encodePayload(b);
  assert.equal(bytes.length, PAYLOAD_LEN);
  assert.equal(PAYLOAD_LEN, 113);
  assert.equal(bytes[0], PAYLOAD_VERSION);
  const back = decodePayload(bytes);
  assert.ok(back.block.equals(b.block) && back.bidder.equals(b.bidder));
  assert.equal(back.price, b.price);
  assert.equal(back.qty, b.qty);
  assert.deepEqual(back.salt, b.salt);
  // Decoding a slice of a larger buffer reads at its own offset.
  const padded = new Uint8Array(PAYLOAD_LEN + 9);
  padded.set(bytes, 9);
  assert.equal(decodePayload(padded.subarray(9)).qty, b.qty);
  assert.throws(() => decodePayload(bytes.slice(0, PAYLOAD_LEN - 1)), /not a v1 bid payload/);
  const v2 = bytes.slice();
  v2[0] = 2;
  assert.throws(() => decodePayload(v2), /not a v1 bid payload/);
  assert.throws(() => encodePayload({ ...b, salt: new Uint8Array(31) }), /salt must be 32 bytes/);
});

test("commitment: the on-chain bid commitment, sensitive to every field", () => {
  const b = bid();
  assert.equal(commitmentHex(b), bytesToHex(bidCommitment(b.block, b.bidder, b.price, b.qty, b.salt)));
  const variants: BidSecret[] = [{ ...b, price: b.price + 1n }, { ...b, qty: b.qty - 1n }, bid(8), { ...b, bidder: b.block }];
  for (const v of variants) assert.notEqual(commitmentHex(v), commitmentHex(b));
});

test("unlock round: first round published at or after the deadline, never before", () => {
  const info = { genesis_time: 1692803367, period: 3 }; // drand quicknet
  for (let off = 0; off < 40; off++) {
    const unlockAt = info.genesis_time + 1000 + off;
    const r = firstRoundAtOrAfter(unlockAt, info);
    const at = roundTime(info as never, r) / 1000;
    assert.ok(at >= unlockAt, `round ${r} publishes at ${at}, before ${unlockAt}`);
    assert.ok(at - unlockAt < info.period, `round ${r} is a period late`);
  }
  // tlock's own roundAt(t) is the round in progress at t, which can publish before t: the reason for the helper.
  const t = info.genesis_time + 1001;
  assert.ok(roundTime(info as never, roundAt(t * 1000, info as never)) / 1000 < t);
});
