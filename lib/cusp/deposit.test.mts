import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey, type Connection } from "@solana/web3.js";
import { toMicro, transferCheckedIx, walletBalances } from "./deposit.ts";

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

test("wire bytes: signature count, signatures, then the message", async () => {
  const { wireBytes } = await import("./deposit.ts");
  const sig = new Uint8Array(64).fill(7);
  const w = wireBytes([{ signature: sig }, { signature: null }], new Uint8Array([1, 2, 3]));
  assert.equal(w.length, 1 + 128 + 3);
  assert.equal(w[0], 2);
  assert.equal(w[1], 7);
  assert.equal(w[65], 0);
  assert.deepEqual([...w.slice(-3)], [1, 2, 3]);
});

test("wallet balances: the account's amount, 0 with no account, and an error when the network does not answer", async () => {
  const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
  const data = new Uint8Array(165);
  new DataView(data.buffer).setBigUint64(64, 12_999_978n, true);
  const net = (read: () => Promise<unknown>) => ({ getBalance: async () => 990_000_000n, getMultipleAccountsInfo: read }) as unknown as Connection;
  const [a, b] = [k(2).toBase58(), k(5).toBase58()];
  assert.deepEqual(await walletBalances(net(async () => [{ data }, null]), k(4), [a, b]), { lamports: 990_000_000n, micro: { [a]: 12_999_978n, [b]: 0n } });
  await assert.rejects(walletBalances(net(async () => Promise.reject(new Error("429"))), k(4), [a, b]));
});
