/**
 * The gateway's Solana Agent Registry client must never touch mainnet, and must turn only real settlements into
 * outcomes. The end-to-end run against the devnet programs is scripts/agent-registry.sh.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Connection } from "@solana/web3.js";
import { MAINNET_GENESIS_HASH } from "@cusp/sdk/agent-registry";

import { AgentRegistryClient, assertNotMainnet, MainnetRefused } from "../src/agent-registry/client";
import { settlementOutcome } from "../src/agent-registry/outcomes";
import type { SettlerEvent } from "../src/spot/settler";

const genesis = (hash: string) => ({ getGenesisHash: async () => hash }) as unknown as Connection;

test("mainnet is refused by genesis hash, whatever the URL says", async () => {
  await assert.rejects(assertNotMainnet(genesis(MAINNET_GENESIS_HASH), "http://127.0.0.1:8899"), MainnetRefused);
  await assert.rejects(assertNotMainnet(genesis("x"), "https://api.mainnet-beta.solana.com"), MainnetRefused);
  assert.equal(await assertNotMainnet(genesis("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"), "https://api.devnet.solana.com"), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
});

test("the client refuses a mainnet cluster and checks the genesis hash before any read or write", async () => {
  assert.throws(() => new AgentRegistryClient({ cluster: "mainnet-beta" as never, rpcUrl: "http://127.0.0.1:8899" }), MainnetRefused);
  const c = new AgentRegistryClient({ cluster: "localnet", rpcUrl: "http://127.0.0.1:8899" });
  (c as unknown as { connection: Connection }).connection = genesis(MAINNET_GENESIS_HASH);
  await assert.rejects(c.read("11111111111111111111111111111111", []), MainnetRefused);
  await assert.rejects(c.events("11111111111111111111111111111111"), MainnetRefused);
});

const ev = (over: Partial<SettlerEvent> & { detail?: Record<string, unknown> }): SettlerEvent => ({
  at: 1_797_000_000_000,
  kind: "settled",
  channel: "Chan1111111111111111111111111111111111111111",
  detail: { cumulative: "2750000", previouslySettled: "500000", signature: "sig" },
  ...over,
});

test("a settled event becomes a settlement outcome for the amount the watermark moved", () => {
  assert.deepEqual(settlementOutcome(ev({}), "Prov"), {
    kind: "settlement",
    lane: "spot",
    cuspProvider: "Prov",
    channel: "Chan1111111111111111111111111111111111111111",
    amount: "2250000",
    signature: "sig",
    at: 1_797_000_000,
  });
});

test("nothing else becomes a settlement outcome", () => {
  assert.equal(settlementOutcome(ev({ kind: "voucher_rejected" }), "Prov"), null);
  assert.equal(settlementOutcome(ev({ kind: "error" }), "Prov"), null);
  assert.equal(settlementOutcome(ev({ detail: { cumulative: "500000", previouslySettled: "500000", signature: "sig" } }), "Prov"), null);
  assert.equal(settlementOutcome(ev({ detail: { cumulative: "9", previouslySettled: "1" } }), "Prov"), null);
});
