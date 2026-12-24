import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { toMicro, transferCheckedIx } from "./deposit.ts";

test("amounts parse to micro-USDC exactly", () => {
  assert.equal(toMicro("5"), 5_000_000n);
  assert.equal(toMicro("0.01"), 10_000n);
  assert.equal(toMicro("12.345678"), 12_345_678n);
  assert.equal(toMicro("1.2345678"), null);
  assert.equal(toMicro("0"), null);
  assert.equal(toMicro("-1"), null);
  assert.equal(toMicro("abc"), null);
});

test("transferChecked is instruction 12 with amount and decimals, the owner signing", () => {
  const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
  const ix = transferCheckedIx({ source: k(1), mint: k(2), destination: k(3), owner: k(4), amount: 5_000_000n, decimals: 6 });
  const d = Uint8Array.from(ix.data as unknown as Uint8Array);
  assert.equal(d[0], 12);
  assert.equal(new DataView(d.buffer).getBigUint64(1, true), 5_000_000n);
  assert.equal(d[9], 6);
  assert.deepEqual(ix.keys.map((x) => [x.isSigner, x.isWritable]), [[false, true], [false, false], [false, true], [true, false]]);
});
