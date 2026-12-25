import assert from "node:assert/strict";
import { test } from "node:test";

import type { Connection } from "@solana/web3.js";

import { DEVNET_GENESIS_HASH } from "@cusp/sdk/program";

import { assertDevnet } from "../src/register";
import { assertNotMainnet } from "../src/settle";

/** Mainnet-beta's genesis hash as its RPC reports it, written out here so a wrong shared constant fails this test. */
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const LOCAL = "11111111111111111111111111111112";
const rpc = (genesis: string) => ({ getGenesisHash: async () => genesis }) as unknown as Connection;

test("settle and withdraw refuse a mainnet RPC on every cluster setting", async () => {
  for (const cluster of ["devnet", "localnet-mainnet-binary"] as const) await assert.rejects(assertNotMainnet(rpc(MAINNET), cluster), /refusing to settle: this RPC is Solana mainnet/);
  await assertNotMainnet(rpc(DEVNET_GENESIS_HASH), "devnet");
  await assertNotMainnet(rpc(LOCAL), "localnet-mainnet-binary");
  await assert.rejects(assertNotMainnet(rpc(LOCAL), "devnet"));
});

test("register and offer refuse a mainnet RPC even when a local validator is allowed", async () => {
  for (const allowLocal of [false, true]) await assert.rejects(assertDevnet(rpc(MAINNET), allowLocal), /genesis 5eykt/);
  await assertDevnet(rpc(DEVNET_GENESIS_HASH));
  await assertDevnet(rpc(LOCAL), true);
  await assert.rejects(assertDevnet(rpc(LOCAL)));
});
