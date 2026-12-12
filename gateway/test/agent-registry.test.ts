/**
 * The gateway's Solana Agent Registry client must never touch mainnet, and must turn only real settlements into
 * outcomes. The end-to-end run against the devnet programs is scripts/agent-registry.sh.
 */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { Connection } from "@solana/web3.js";
import { MAINNET_GENESIS_HASH, type AgentRegistryReading } from "@cusp/sdk/agent-registry";

import { AgentRegistryClient, assertNotMainnet, MainnetRefused, withRetry } from "../src/agent-registry/client";
import { settlementOutcome } from "../src/agent-registry/outcomes";
import { loadReadings, saveReading } from "../src/agent-registry/readings";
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

test("readings are stored per provider and a missing or malformed file serves nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "cusp-8004-"));
  const path = join(dir, "agent-registry.json");
  assert.deepEqual(loadReadings(path), {});
  const r = { asset: "A", readAt: 1 } as unknown as AgentRegistryReading;
  saveReading(path, "P1", r);
  saveReading(path, "P2", { ...r, asset: "B" });
  saveReading(path, "P1", { ...r, readAt: 2 });
  const all = loadReadings(path);
  assert.deepEqual(Object.keys(all).sort(), ["P1", "P2"]);
  assert.equal(all.P1.readAt, 2);
  writeFileSync(path, "[1,2]");
  assert.deepEqual(loadReadings(path), {});
});

test("reads refused for rate are retried with backoff; other errors are not", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  let n = 0;
  assert.equal(await withRetry(async () => (++n < 3 ? Promise.reject(new Error("429 Too Many Requests")) : "ok"), 7, sleep), "ok");
  assert.deepEqual(waits, [500, 1000]);
  let m = 0;
  await assert.rejects(withRetry(async () => (++m, Promise.reject(new Error("invalid param"))), 7, sleep), /invalid param/);
  assert.equal(m, 1);
  await assert.rejects(withRetry(() => Promise.reject(new Error("Too many requests for a specific RPC call")), 3, sleep), /Too many/);
});
