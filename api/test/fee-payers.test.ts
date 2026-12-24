import assert from "node:assert/strict";
import { test } from "node:test";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { assessFeePayers, feePayers, FEE_PAYER_LOW_LAMPORTS, type FeeEnv } from "../src/fee-payers";

const hex = (b: number) => Buffer.alloc(32, b).toString("hex");
const addr = (b: number) => publicKeyOf({ seed: new Uint8Array(32).fill(b) });

test("fee payers: the operator, treasury and lifecycle keys, once per address", () => {
  const env = { OPERATOR_KEY: hex(1), TREASURY_KEY: hex(2), LIFECYCLE_KEY: hex(2) } as unknown as FeeEnv;
  assert.deepEqual(feePayers(env), [
    { name: "operator", address: addr(1) },
    { name: "treasury", address: addr(2) },
  ]);
  assert.deepEqual(feePayers({ OPERATOR_KEY: "not hex" } as unknown as FeeEnv), [], "a malformed key is skipped, not thrown");
});

test("fee payers: a low key is flagged, and on devnet asks for an airdrop at most once a day", () => {
  const payers = [
    { name: "operator", address: addr(1) },
    { name: "treasury", address: addr(2) },
    { name: "lifecycle", address: addr(3) },
  ];
  const now = 10 * 86_400_000;
  const accounts = [{ lamports: FEE_PAYER_LOW_LAMPORTS * 3 }, { lamports: FEE_PAYER_LOW_LAMPORTS - 1 }, null];
  const fresh = assessFeePayers(payers, accounts, { lowLamports: FEE_PAYER_LOW_LAMPORTS, devnet: true, lastAirdrop: new Map(), now });
  assert.deepEqual(fresh.map((r) => [r.name, r.low, r.airdrop, r.lamports]), [
    ["operator", false, false, FEE_PAYER_LOW_LAMPORTS * 3],
    ["treasury", true, true, FEE_PAYER_LOW_LAMPORTS - 1],
    ["lifecycle", true, true, 0],
  ]);
  const recent = assessFeePayers(payers, accounts, { lowLamports: FEE_PAYER_LOW_LAMPORTS, devnet: true, lastAirdrop: new Map([[addr(2), now - 3_600_000]]), now });
  assert.equal(recent[1]!.airdrop, false, "asked an hour ago: not again");
  assert.equal(recent[2]!.airdrop, true);
  const mainnet = assessFeePayers(payers, accounts, { lowLamports: FEE_PAYER_LOW_LAMPORTS, devnet: false, lastAirdrop: new Map(), now });
  assert.ok(mainnet.every((r) => !r.airdrop) && mainnet[1]!.low, "off devnet: alert only");
});
