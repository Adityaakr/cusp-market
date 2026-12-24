/**
 * `cusp-node register` and `offer` on devnet, through the real CLI.
 *
 * A throwaway provider authority is funded from CUSP_LIVE_FUNDER: 0.1 SOL, plus test USDC minted when the funder is
 * the settlement mint's authority. A node is set up against a fake engine whose model maps to the program's test model
 * entry (`cusp-test/stub-model`), so no catalogue entry is claimed. Then:
 *   register (stake + receipt key + offer) → re-register is a no-op → offer re-prices (version 2) → state read back.
 *
 *   CUSP_LIVE_FUNDER=/path/owner.json CUSP_LIVE_HOME=/path/keys/devnet-node npx tsx test/live/register-devnet.ts out.json
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAccount, getAssociatedTokenAddressSync, getMint } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from "@solana/web3.js";

import { CuspProgramClient, DEVNET_RPC } from "@cusp/sdk/program";

import type { NodeConfig } from "../../src/config";
import { readKeyFile } from "../../src/keys";
import { FakeEngine } from "../fake-engine";
import { MockGateway } from "../mock-gateway";

const NODE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TSX = join(NODE_DIR, "node_modules/.bin/tsx");
const OUT = process.argv[2] ?? join(tmpdir(), `cusp-node-register-${Date.now()}.json`);
const RPC = process.env.CUSP_LIVE_RPC ?? DEVNET_RPC;
const STUB_ROOT = "dfb0e2ed791d985630c9ca2deddc6ad647a1ca8e5f3d81f8419b47039e79c787";
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), rpc: RPC.replace(/api-key=[^&]+/, "api-key=…") };
const step = (k: string, v: unknown) => {
  results[k] = v;
  console.log(`✓ ${k}`);
};

/** Runs the CLI. `out` is stdout (JSON with --json); `err` is stderr, where web3.js also reports RPC retries. */
function run(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = spawn(TSX, ["src/cli.ts", ...args], { cwd: NODE_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("exit", (code) => resolve({ code, out, err }));
  });
}

async function main(): Promise<void> {
  const funderPath = process.env.CUSP_LIVE_FUNDER;
  assert.ok(funderPath, "set CUSP_LIVE_FUNDER to a funded devnet keypair file");
  const home = process.env.CUSP_LIVE_HOME ?? mkdtempSync(join(tmpdir(), "cusp-node-devnet-"));
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(funderPath, "utf8")) as number[]));
  const conn = new Connection(RPC, "confirmed");
  const client = new CuspProgramClient(conn);

  // A node set up through the CLI against a fake engine and a catalogue holding the program's test model.
  const gw = new MockGateway();
  await gw.start();
  const engine = new FakeEngine({ modelName: "stub-model" });
  await engine.start();
  const catalogue = join(mkdtempSync(join(tmpdir(), "cusp-cat-")), "catalogue.json");
  writeFileSync(catalogue, JSON.stringify([{ id: "cusp-test/stub-model", contextLength: 8192, supports: { tools: true, json: true, reasoning: false }, manifests: [{ root: STUB_ROOT, repo: "cusp-test/stub-model", commit: "0".repeat(40), file: null, quantization: "stub", base: null }] }]));
  try {
    if (!existsSync(join(home, "config.json"))) {
      const init = await run(["init", "--home", home, "--api", gw.url, "--engine-url", engine.url, "--catalogue", catalogue, "--map", `stub-model=cusp-test/stub-model@${STUB_ROOT}`, "--status-port", "0"]);
      assert.equal(init.code, 0, init.out + init.err);
    }
    const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
    const authority = new PublicKey(cfg.provider);
    const receiptKey = readKeyFile(cfg.receiptKeyPath).publicKey;
    step("node set up", { provider: cfg.provider, receiptKey, model: cfg.models[0]!.id, manifestRoot: cfg.models[0]!.manifestRoot });

    // Fund the throwaway authority: SOL for fees and rent, test USDC for the stake.
    const config = await client.fetchConfig();
    const funding: string[] = [];
    if ((await conn.getBalance(authority)) < 0.05 * LAMPORTS_PER_SOL) {
      funding.push(await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: authority, lamports: 0.1 * LAMPORTS_PER_SOL })), [funder], { commitment: "confirmed" }));
    }
    const ata = getAssociatedTokenAddressSync(config.usdcMint, authority, true);
    const have = await getAccount(conn, ata, "confirmed").then((a) => a.amount, () => 0n);
    if (have < config.minStake) {
      const mint = await getMint(conn, config.usdcMint, "confirmed");
      assert.ok(mint.mintAuthority?.equals(funder.publicKey), "the funder is not the settlement mint's authority; send the authority test USDC another way");
      funding.push(await sendAndConfirmTransaction(conn, new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, authority, config.usdcMint), createMintToInstruction(config.usdcMint, ata, funder.publicKey, config.minStake * 2n)), [funder], { commitment: "confirmed" }));
    }
    step("authority funded", { sol: (await conn.getBalance(authority)) / LAMPORTS_PER_SOL, testUsdcMicro: (await getAccount(conn, ata, "confirmed")).amount.toString(), signatures: funding });

    const reg = await run(["register", "--home", home, "--rpc", RPC, "--name", "cusp-node devnet proof", "--stake", "10", "--price-in", "0.10", "--price-out", "0.30", "--price-cached", "0.05", "--json"]);
    assert.equal(reg.code, 0, reg.out + reg.err);
    const r = JSON.parse(reg.out) as { steps: { what: string; signature: string | null }[] };
    step("cusp-node register", r.steps);
    const again = JSON.parse((await run(["register", "--home", home, "--rpc", RPC, "--price-in", "0.10", "--price-out", "0.30", "--price-cached", "0.05", "--json"])).out) as { steps: { what: string }[] };
    assert.ok(again.steps.every((s) => s.what.startsWith("upsert_offer")), "re-register only refreshes offers");

    const off = await run(["offer", "--home", home, "--rpc", RPC, "--price-in", "0.12", "--price-out", "0.35", "--json"]);
    assert.equal(off.code, 0, off.out + off.err);
    step("cusp-node offer (re-price)", JSON.parse(off.out));

    const view = await client.fetchProvider(authority);
    const o = await client.fetchOffer(authority, STUB_ROOT);
    assert.ok(view && o);
    assert.equal(view.stake, 10_000_000n);
    assert.equal((await client.receiptKeyOwner(new PublicKey(receiptKey)))?.toBase58(), cfg.provider);
    assert.equal(o.priceIn, 120_000n);
    assert.equal(o.priceOut, 350_000n);
    assert.ok(o.version >= 2);
    step("on chain", { provider: { status: view.status, stake: view.stake.toString(), receiptKeys: view.receiptKeys, offers: view.offers }, offer: { priceIn: o.priceIn.toString(), priceOut: o.priceOut.toString(), priceCached: o.priceCached.toString(), version: o.version, quantization: o.quantization, flags: o.flags, active: o.active } });

    // Stake: top the authority up with 1 test USDC, add it, start unbonding it, and see withdraw refused until then.
    const top = await sendAndConfirmTransaction(conn, new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, authority, config.usdcMint), createMintToInstruction(config.usdcMint, ata, funder.publicKey, 1_000_000n)), [funder], { commitment: "confirmed" });
    const stakeBefore = (await client.fetchProvider(authority))!.stake;
    const add = await run(["stake", "add", "1", "--home", home, "--rpc", RPC, "--json"]);
    assert.equal(add.code, 0, add.out + add.err);
    const un = await run(["stake", "unstake", "1", "--home", home, "--rpc", RPC, "--json"]);
    assert.equal(un.code, 0, un.out + un.err);
    const wd = await run(["stake", "withdraw", "--home", home, "--rpc", RPC]);
    assert.notEqual(wd.code, 0);
    assert.match(wd.err, /unbonds at/);
    const after = (await client.fetchProvider(authority))!;
    assert.equal(after.stake, stakeBefore);
    assert.ok(after.unbondingAmount >= 1_000_000n);
    step("cusp-node stake add / unstake / withdraw", { topUp: top, add: (JSON.parse(add.out) as { steps: unknown }).steps, unstake: (JSON.parse(un.out) as { steps: unknown }).steps, withdrawRefused: wd.err.trim().split("\n").at(-1), stake: after.stake.toString(), unbonding: after.unbondingAmount.toString(), unbondingAt: new Date(after.unbondingAt * 1000).toISOString() });
    results.ok = true;
  } catch (e) {
    results.ok = false;
    results.error = String((e as Error).stack ?? e);
    throw e;
  } finally {
    await gw.stop();
    await engine.stop();
    results.finishedAt = new Date().toISOString();
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log(`result: ${OUT}`);
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
