import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { encodeBase58 } from "@cusp/sdk/base58";
import { canonicalJson } from "@cusp/sdk/canonical";

import { anchorPda, ANCHOR_EPOCH_DISCRIMINATOR } from "../src/anchor/receipts";
import { buildTransaction, decodeTransaction, fromBase64, keySigner, MAX_TX_BYTES, type AccountInfo } from "../src/payments/solana";
import { splitCost } from "../src/pricing";
import {
  configPda,
  DAY_MS,
  decodeConfig,
  decodeDevVault,
  decodeModelEntry,
  developerShare,
  devVaultPda,
  DISC,
  FUND_DEV_VAULTS_DISCRIMINATOR,
  fundDevVaults,
  fundDevVaultsIx,
  KIND_USAGE,
  modelPda,
  parseUsageLeafFile,
  PER_TX,
  SETTLE_DELAY_MS,
  usageDay,
  usageLeafBytes,
  usageLeafFile,
  usageProof,
  usageRoot,
  vaultsView,
  type ShareRow,
} from "../src/royalty/vaults";
import { d1 } from "./support/d1";
import { DEVNET } from "./support/devnet-accounts";

// The program SDK's own tree code, loaded untyped (it is checked under the SDK's tsconfig, not this one).
const sdkMerklePath = "../../sdk/src/program/merkle";
const sdk = (await import(sdkMerklePath)) as {
  merkleRoot(leaves: Uint8Array[]): Uint8Array;
  merkleProof(leaves: Uint8Array[], leaf: Uint8Array): Uint8Array[];
  usageLeafBytes(root: string, epoch: number, amount: bigint): Uint8Array;
  verifyProof(root: Uint8Array, leaf: Uint8Array, proof: Uint8Array[]): boolean;
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const root = (n: number) => hex(new Uint8Array(32).fill(n));
const row = (o: Partial<ShareRow> & { manifestRoot: string; providerMicro: bigint }): ShareRow => ({ account: "buyer", provider: "prov", royaltyBps: 0, ...o });

test("the developer share is what the buyer was billed for it: provider amount × bps, rounded up per request", () => {
  for (const p of [0n, 1n, 15n, 99n, 100n, 101n, 182n, 8008n, 1_000_000n]) {
    assert.equal(developerShare(p, 100), splitCost(p, { feeBps: 200, devShareBps: 100, royaltyBps: 0 }).developer, `provider ${p}`);
    assert.equal(developerShare(p, 100 + 500), splitCost(p, { feeBps: 200, devShareBps: 100, royaltyBps: 500 }).developer, `provider ${p} with royalty`);
  }
  assert.equal(developerShare(15n, 100), 1n, "a tiny request still pays its rounded-up share");
  assert.equal(developerShare(1_000_000n, 100, 400_000n), 6_000n, "a credit lowers the share with the provider amount");
  assert.equal(developerShare(100n, 100, 500n), 0n, "a credit never takes the share below zero");
  assert.equal(developerShare(100n, 0), 0n);
});

test("a day's usage: per build, independent buyers only, unregistered builds set aside", () => {
  const A = root(1), B = root(2), C = root(3);
  const rows = [
    row({ manifestRoot: B, providerMicro: 1_000n }),
    row({ manifestRoot: A, providerMicro: 150n }),
    row({ manifestRoot: A, providerMicro: 150n, royaltyBps: 250 }),
    row({ manifestRoot: A, providerMicro: 10_000n, account: "verifier" }),
    row({ manifestRoot: A, providerMicro: 10_000n, account: "prov", provider: "prov" }),
    row({ manifestRoot: C, providerMicro: 500n }),
    row({ manifestRoot: B, providerMicro: 0n }),
  ];
  const day = usageDay(rows, 20_811, 100, { exclude: new Set(["verifier"]), registered: (r) => r !== C });
  assert.deepEqual(day.entries, [
    { manifestRoot: A, amountMicro: 2n + 6n, requests: 2 },
    { manifestRoot: B, amountMicro: 10n, requests: 1 },
  ]);
  assert.equal(day.totalMicro, 18n);
  assert.deepEqual(day.unregistered, [{ manifestRoot: C, amountMicro: 5n, requests: 1 }]);
  assert.equal(day.excluded, 2);
  // The share comes from the chain's dev_share_bps, not a constant.
  assert.equal(usageDay(rows, 20_811, 200, { exclude: new Set(["verifier"]) }).totalMicro, 3n + 7n + 20n + 10n);
});

test("usage tree and leaves match the program SDK's Merkle rules; the leaf file round-trips", () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ manifestRoot: root(i * 17 + 3), amountMicro: BigInt(i * 1000 + 7), requests: i + 1 }));
  const leaves = entries.map((e) => sdk.usageLeafBytes(e.manifestRoot, 20_811, e.amountMicro));
  assert.deepEqual(entries.map((e) => hex(usageLeafBytes(e.manifestRoot, 20_811, e.amountMicro))), leaves.map(hex));
  assert.equal(usageRoot(20_811, entries), hex(sdk.merkleRoot(leaves)));
  for (const [i, e] of entries.entries()) assert.deepEqual(usageProof(20_811, entries, e.manifestRoot), sdk.merkleProof(leaves, leaves[i]!).map(hex));
  assert.equal(usageProof(20_811, entries, root(250)), null);
  const day = { epoch: 20_811, devShareBps: 100, entries, totalMicro: entries.reduce((a, e) => a + e.amountMicro, 0n) };
  const file = usageLeafFile(day);
  assert.deepEqual(parseUsageLeafFile(file), { epoch: day.epoch, entries: day.entries, totalMicro: day.totalMicro });
  assert.equal(usageLeafFile(parseUsageLeafFile(file)), file, "the stored file rebuilds byte for byte");
  // The verifier's cusp.usage/1 file (verifier/src/chain/fund.ts): canonical JSON, entries in leaf-hash order, each
  // with its leaf bytes, hash and a proof that checks against the root.
  const j = JSON.parse(file) as { schema: string; epoch: number; root: string; totalMicro: string; entries: { manifestRoot: string; amountMicro: string; requests: number; bytes: string; hash: string; proof: string[] }[] };
  assert.equal(file, canonicalJson(j));
  assert.deepEqual(Object.keys(j), ["entries", "epoch", "root", "schema", "totalMicro"]);
  assert.equal(j.schema, "cusp.usage/1");
  assert.equal(j.root, usageRoot(20_811, entries));
  assert.equal(j.totalMicro, String(day.totalMicro));
  assert.deepEqual(j.entries.map((e) => e.hash), [...j.entries.map((e) => e.hash)].sort());
  for (const e of j.entries) {
    assert.deepEqual(Object.keys(e), ["amountMicro", "bytes", "hash", "manifestRoot", "proof", "requests"]);
    assert.equal(e.hash, hex(sha256(Buffer.concat([Buffer.of(0), Buffer.from(e.bytes, "hex")]))));
    assert.equal(sdk.verifyProof(Buffer.from(j.root, "hex"), Buffer.from(e.bytes, "hex"), e.proof.map((x) => Buffer.from(x, "hex"))), true);
  }
});

test("fund_dev_vaults instruction: IDL discriminator, account order, Borsh args; a full chunk fits one transaction", async () => {
  const idl = JSON.parse(readFileSync(new URL("../../sdk/src/program/idl/cusp.json", import.meta.url), "utf8")) as { instructions: { name: string; discriminator: number[]; accounts: { name: string }[] }[]; accounts: { name: string; discriminator: number[] }[] };
  const ix = idl.instructions.find((i) => i.name === "fund_dev_vaults")!;
  assert.deepEqual([...FUND_DEV_VAULTS_DISCRIMINATOR], ix.discriminator);
  assert.deepEqual(ix.accounts.map((a) => a.name), ["operator", "config", "anchor", "source", "usdc_mint", "token_program"]);
  for (const [name, d] of [["Config", DISC.config], ["DevVault", DISC.devVault], ["ModelEntry", DISC.modelEntry]] as const) assert.deepEqual([...d], idl.accounts.find((a) => a.name === name)!.discriminator);
  const signer = keySigner(new Uint8Array(32).fill(9));
  const entries = Array.from({ length: PER_TX }, (_, i) => ({ manifestRoot: root(i + 1), amountMicro: BigInt(1000 + i) }));
  const built = fundDevVaultsIx({ operator: signer.publicKey, usdcMint: "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum", source: "AVQ8mhH71v2autYyiygd9y9VURcVdtsoPbEcEsbQ91yy", epoch: 20_811, entries });
  assert.equal(built.keys.length, 6 + 2 * PER_TX);
  assert.equal(built.keys[2]!.pubkey, anchorPda(KIND_USAGE, 20_811));
  assert.equal(built.keys[6]!.pubkey, devVaultPda(root(1)));
  assert.equal(built.keys.slice(6).every((k) => k.isWritable), true);
  const d = Buffer.from(built.data);
  assert.equal(d.readBigUInt64LE(8), 20_811n);
  assert.equal(d.readBigUInt64LE(16), entries.reduce((a, e) => a + e.amountMicro, 0n));
  assert.equal(d.readUInt32LE(24), PER_TX);
  assert.equal(hex(d.subarray(28, 60)), root(1));
  assert.equal(d.readBigUInt64LE(60), 1000n);
  const tx = await buildTransaction(signer, [built], encodeBase58(new Uint8Array(32).fill(1)));
  assert.ok(tx.wire.length <= MAX_TX_BYTES, `${tx.wire.length} bytes`);
});

test("account decoders read real devnet accounts", () => {
  const cfg = decodeConfig(fromBase64(DEVNET.config));
  assert.deepEqual(cfg, { operator: "93DXBgMAdUxDPM5BeAXVGxQgXycuRYLvQEnBBoNv3CM7", usdcMint: "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum", feeBps: 200, devShareBps: 100, maxRoyaltyBps: 1000, paused: false });
  const v = decodeDevVault(fromBase64(DEVNET.vault));
  assert.equal(v.manifestRoot, "74709737c62ca461db3677149cabe1024cdc4d254bd19656af5912a638462f48");
  assert.equal(v.accruedMicro, 653n);
  assert.equal(v.withdrawnMicro, 653n);
  assert.equal(v.lastFundedEpoch, 20_000);
  assert.deepEqual(decodeModelEntry(fromBase64(DEVNET.model)), { manifestRoot: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", slug: "qwen/qwen3-8b", hfRepo: "Qwen/Qwen3-8B-GGUF", quantization: "int4", claim: "unclaimed", payout: null, royaltyBps: 0 });
  const claimed = decodeModelEntry(fromBase64(DEVNET.testmodel));
  assert.equal(claimed.claim, "claimed");
  assert.equal(claimed.payout, "H1UyxFpzxUN3MbcJxjE31tyMJuPTQLwuFtGsnkwjRAsu");
  assert.throws(() => decodeDevVault(fromBase64(DEVNET.config)), /not a DevVault/);
});

/* ---------- the daily job against D1 and a chain that behaves like the program ---------- */

const OPERATOR_SEED = new Uint8Array(32).fill(7);
const operator = keySigner(OPERATOR_SEED);

function configBytes(devShareBps = 100): Uint8Array {
  const b = fromBase64(DEVNET.config).slice();
  b.set(Buffer.from(ed25519.getPublicKey(OPERATOR_SEED)), 8 + 64); // operator slot
  new DataView(b.buffer).setUint16(8 + 32 * 9 + 2, devShareBps, true);
  return b;
}

function vaultBytes(manifestRoot: string, accrued = 0n, lastFunded = 0n): Uint8Array {
  const b = fromBase64(DEVNET.vault).slice();
  b.set(Buffer.from(manifestRoot, "hex"), 8);
  const v = new DataView(b.buffer);
  v.setBigUint64(72, accrued, true);
  v.setBigUint64(80, 0n, true);
  v.setBigUint64(320, lastFunded, true);
  return b;
}

class FakeChain {
  accounts = new Map<string, Uint8Array>();
  sent: { kind: "anchor" | "fund"; epoch: number; entries?: { root: string; amount: bigint }[]; root?: string }[] = [];
  usdc = 100_000_000n;
  failNextFund = false;
  private n = 0;
  constructor(devShareBps = 100) {
    this.accounts.set(configPda(), configBytes(devShareBps));
  }
  info = (data: Uint8Array): AccountInfo => ({ owner: "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE", lamports: 1, data, executable: false });
  async getAccountInfo(a: string) {
    const d = this.accounts.get(a);
    return d ? this.info(d) : null;
  }
  async getMultipleAccounts(as: string[]) {
    return Promise.all(as.map((a) => this.getAccountInfo(a)));
  }
  async getLatestBlockhash() {
    return { blockhash: encodeBase58(new Uint8Array(32).fill(2)), lastValidBlockHeight: 1 };
  }
  async getSlot() {
    return 1;
  }
  async getTokenBalance() {
    return this.usdc;
  }
  async confirm() {}
  async sendTransaction(wire: Uint8Array) {
    const tx = decodeTransaction(wire);
    for (const ix of tx.instructions) {
      const data = Buffer.from(ix.data);
      const disc = [...data.subarray(0, 8)];
      if (disc.join() === [...ANCHOR_EPOCH_DISCRIMINATOR].join()) {
        const epoch = Number(data.readBigUInt64LE(9));
        const pda = anchorPda(data[8]!, epoch);
        if (this.accounts.has(pda)) throw new Error("anchor already exists");
        this.accounts.set(pda, Uint8Array.from([...new Uint8Array(8), ...data.subarray(8, 49)]));
        this.sent.push({ kind: "anchor", epoch, root: hex(data.subarray(17, 49)) });
      } else if (disc.join() === [...FUND_DEV_VAULTS_DISCRIMINATOR].join()) {
        if (this.failNextFund) {
          this.failNextFund = false;
          throw new Error("RPC dropped the transaction");
        }
        const epoch = Number(data.readBigUInt64LE(8));
        const total = data.readBigUInt64LE(16);
        const n = data.readUInt32LE(24);
        const entries = Array.from({ length: n }, (_, i) => ({ root: hex(data.subarray(28 + 40 * i, 60 + 40 * i)), amount: data.readBigUInt64LE(60 + 40 * i) }));
        assert.equal(entries.reduce((a, e) => a + e.amount, 0n), total, "entries sum to the declared total");
        if (!this.accounts.has(anchorPda(KIND_USAGE, epoch))) throw new Error("no usage anchor");
        for (const e of entries) {
          const v = decodeDevVault(this.accounts.get(devVaultPda(e.root))!);
          if (v.lastFundedEpoch >= epoch) throw new Error("AlreadyFunded");
          this.accounts.set(devVaultPda(e.root), vaultBytes(e.root, v.accruedMicro + e.amount, BigInt(epoch)));
        }
        this.usdc -= total;
        this.sent.push({ kind: "fund", epoch, entries });
      }
    }
    return `sig${++this.n}`;
  }
  async call<T>(method: string, params: unknown[]): Promise<T> {
    assert.equal(method, "getProgramAccounts");
    const want = (params[1] as { filters: { memcmp: { bytes: string } }[] }).filters[0]!.memcmp.bytes;
    return [...this.accounts.values()].filter((d) => encodeBase58(d.subarray(0, 8)) === want).map((d) => ({ account: { data: [Buffer.from(d).toString("base64"), "base64"] } })) as T;
  }
}

async function insertRequest(db: D1Database, o: { id: string; day: number; manifest: string | null; providerMicro: number; account?: string; provider?: string; status?: string }) {
  const p = BigInt(o.providerMicro);
  const s = splitCost(p, { feeBps: 200, devShareBps: 100, royaltyBps: 0 });
  await db
    .prepare("INSERT INTO requests (id, account, provider, model, status, billed_micro, provider_micro, manifest_root, offer, created_at) VALUES (?, ?, ?, 'm', ?, ?, ?, ?, ?, ?)")
    .bind(o.id, o.account ?? "buyer", o.provider ?? "prov", o.status ?? "ok", s.total.toString(), p.toString(), o.manifest, JSON.stringify({ feeBps: 300, devShareBps: 100, royaltyBps: 0 }), o.day * DAY_MS + 3_600_000)
    .run();
}

const DAY = 20_811;
const AFTER = (DAY + 1) * DAY_MS + SETTLE_DELAY_MS + 60_000;

test("daily job: anchors the day's usage root, funds each vault by exactly its share, records history, runs once", async () => {
  const db = d1();
  const chain = new FakeChain();
  const A = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", B = "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f", U = root(99);
  chain.accounts.set(devVaultPda(A), vaultBytes(A));
  chain.accounts.set(devVaultPda(B), vaultBytes(B));
  chain.accounts.set(modelPda(A), fromBase64(DEVNET.model));
  await insertRequest(db, { id: "r1", day: DAY, manifest: A, providerMicro: 8008 });
  await insertRequest(db, { id: "r2", day: DAY, manifest: A, providerMicro: 15 });
  await insertRequest(db, { id: "r3", day: DAY, manifest: B, providerMicro: 2178 });
  await insertRequest(db, { id: "r4", day: DAY, manifest: B, providerMicro: 5000, account: "canary" });
  await insertRequest(db, { id: "r5", day: DAY, manifest: U, providerMicro: 900 });
  await insertRequest(db, { id: "r6", day: DAY, manifest: null, providerMicro: 900 });
  await insertRequest(db, { id: "r7", day: DAY, manifest: A, providerMicro: 900, status: "error" });
  await insertRequest(db, { id: "r8", day: DAY + 1, manifest: A, providerMicro: 900 });
  // A recount the gateway applied: the provider gave back 1,000 of r3's 2,178.
  await db.prepare("INSERT INTO verifier_reports (id, kind, at, body, received_at) VALUES ('c1', 'credit', 1, ?, 1)").bind(JSON.stringify({ requestId: "r3", providerMicro: "1000", buyerMicro: "1030" })).run();
  await db.prepare("INSERT INTO verifier_reports (id, kind, at, body, received_at) VALUES ('credit-applied:r3', 'credit-applied', 1, '{}', 1)").run();
  const deps = { db, rpc: chain, operator, baseUrl: "https://api.example", exclude: new Set(["canary"]) };

  // Before the day has settled: nothing.
  assert.deepEqual(await fundDevVaults({ ...deps, now: (DAY + 1) * DAY_MS + 60_000 }), []);

  const [r] = await fundDevVaults({ ...deps, now: AFTER });
  assert.equal(r!.error, undefined);
  const shareA = developerShare(8008n, 100) + developerShare(15n, 100); // 81 + 1
  const shareB = developerShare(2178n, 100, 1000n); // 12
  assert.equal(shareA, 82n);
  assert.equal(shareB, 12n);
  assert.equal(r!.totalMicro, String(shareA + shareB));
  assert.equal(chain.sent[0]!.kind, "anchor");
  assert.equal(chain.sent[0]!.root, usageRoot(DAY, [{ manifestRoot: A, amountMicro: shareA, requests: 2 }, { manifestRoot: B, amountMicro: shareB, requests: 1 }]));
  assert.deepEqual(chain.sent[1], { kind: "fund", epoch: DAY, entries: [{ root: A, amount: shareA }, { root: B, amount: shareB }] });
  assert.equal(decodeDevVault(chain.accounts.get(devVaultPda(A))!).accruedMicro, shareA);
  assert.equal(chain.usdc, 100_000_000n - shareA - shareB);

  // The leaf file is stored and hashes to the anchored leaves_hash.
  const a = await db.prepare("SELECT root, count, leaves, leaves_hash, signature, uri FROM anchors WHERE kind = 'usage' AND epoch = ?").bind(DAY).first<{ root: string; count: number; leaves: string; leaves_hash: string; signature: string; uri: string }>();
  assert.equal(a!.count, 2);
  assert.equal(a!.uri, `https://api.example/v1/anchors/usage/${DAY}.json`);
  assert.equal(a!.signature, "sig1");
  assert.equal(hex(sha256(new TextEncoder().encode(a!.leaves))), a!.leaves_hash);
  assert.equal(parseUsageLeafFile(a!.leaves).totalMicro, shareA + shareB);

  // Done: the next runs send nothing.
  assert.deepEqual(await fundDevVaults({ ...deps, now: AFTER + 300_000 }), []);
  assert.equal(chain.sent.length, 2);

  const view = await vaultsView(db, chain);
  assert.equal(view.dev_share_bps, 100);
  assert.equal(view.funded_total_micro, String(shareA + shareB));
  assert.deepEqual(view.fundings.map((f) => [f.manifest_root, f.amount_micro, f.requests, f.signature]).sort(), [[A, "82", 2, "sig2"], [B, "12", 1, "sig2"]]);
  const va = view.vaults.find((v) => v.manifest_root === A)!;
  assert.equal(va.model, "qwen/qwen3-8b");
  assert.equal(va.accrued_micro, "82");
  assert.equal(va.last_funded_epoch, DAY);
  assert.equal(va.days_funded, 1);
});

test("daily job: a failed funding is retried with the same root and never pays a vault twice", async () => {
  const db = d1();
  const chain = new FakeChain(150);
  const A = root(5), B = root(6);
  chain.accounts.set(devVaultPda(A), vaultBytes(A));
  chain.accounts.set(devVaultPda(B), vaultBytes(B));
  await insertRequest(db, { id: "r1", day: DAY, manifest: A, providerMicro: 1000 });
  await insertRequest(db, { id: "r2", day: DAY, manifest: B, providerMicro: 2000 });
  const deps = { db, rpc: chain, operator, baseUrl: "https://api.example", exclude: new Set<string>() };
  chain.failNextFund = true;
  const [r1] = await fundDevVaults({ ...deps, now: AFTER });
  assert.match(r1!.error!, /dropped/);
  assert.equal(chain.sent.filter((s) => s.kind === "anchor").length, 1);
  // A late request for that day does not change the stored root.
  await insertRequest(db, { id: "r3", day: DAY, manifest: A, providerMicro: 50_000 });
  const [r2] = await fundDevVaults({ ...deps, now: AFTER + 300_000 });
  assert.equal(r2!.error, undefined);
  assert.deepEqual(chain.sent.filter((s) => s.kind === "fund").map((s) => s.entries), [[{ root: A, amount: 15n }, { root: B, amount: 30n }]], "chain's dev_share_bps (150) used, once");
  // A vault the chain already funded for the day (a lost confirmation) is recorded, not paid again.
  const db2 = d1();
  const chain2 = new FakeChain();
  chain2.accounts.set(devVaultPda(A), vaultBytes(A, 10n, BigInt(DAY)));
  chain2.accounts.set(devVaultPda(B), vaultBytes(B));
  await insertRequest(db2, { id: "r1", day: DAY, manifest: A, providerMicro: 1000 });
  await insertRequest(db2, { id: "r2", day: DAY, manifest: B, providerMicro: 2000 });
  const [r3] = await fundDevVaults({ ...deps, db: db2, rpc: chain2, now: AFTER });
  assert.equal(r3!.error, undefined);
  assert.deepEqual(chain2.sent.filter((s) => s.kind === "fund").map((s) => s.entries), [[{ root: B, amount: 20n }]]);
  const rec = await db2.prepare("SELECT signature FROM dev_fundings WHERE epoch = ? AND manifest_root = ?").bind(DAY, A).first<{ signature: string }>();
  assert.equal(rec!.signature, "on-chain");
  assert.deepEqual(await fundDevVaults({ ...deps, db: db2, rpc: chain2, now: AFTER + 300_000 }), []);
});

test("daily job refuses a key that is not the program's operator, and records without a key", async () => {
  const db = d1();
  const chain = new FakeChain();
  const A = root(5);
  chain.accounts.set(devVaultPda(A), vaultBytes(A));
  await insertRequest(db, { id: "r1", day: DAY, manifest: A, providerMicro: 1000 });
  const [r0] = await fundDevVaults({ db, rpc: chain, operator: null, baseUrl: "https://x", exclude: new Set(), now: AFTER });
  assert.match(r0!.error!, /recorded, not posted/);
  const [r1] = await fundDevVaults({ db, rpc: chain, operator: keySigner(new Uint8Array(32).fill(8)), baseUrl: "https://x", exclude: new Set(), now: AFTER });
  assert.match(r1!.error!, /program's operator is/);
  assert.equal(chain.sent.length, 0);
  // A day with nothing payable (no vault on chain) is recorded as done and not computed again.
  const db2 = d1();
  await insertRequest(db2, { id: "r1", day: DAY, manifest: root(77), providerMicro: 1000 });
  const [r2] = await fundDevVaults({ db: db2, rpc: chain, operator, baseUrl: "https://x", exclude: new Set(), now: AFTER });
  assert.equal(r2!.entries, 0);
  assert.deepEqual(await fundDevVaults({ db: db2, rpc: chain, operator, baseUrl: "https://x", exclude: new Set(), now: AFTER }), []);
});
