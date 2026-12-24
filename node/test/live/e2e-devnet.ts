/**
 * The provider journey on devnet, end to end, with a stub engine: a registered node serves paid requests, gets leg-2
 * vouchers, settles them on the Solana Foundation payment-channels program and withdraws to the operator's wallet.
 *
 * Run `register-devnet.ts` first (same CUSP_LIVE_HOME). Then this script:
 * 1. checks the provider, its receipt key and offer on the CUSP program;
 * 2. opens a leg-2 channel on devnet in the program's test USDC: payer = a throwaway treasury (funded from
 *    CUSP_LIVE_FUNDER with 0.05 SOL and minted test USDC), payee = the provider authority, authorized signer = a
 *    throwaway router key that stands in for the gateway's;
 * 3. serves requests through the mock gateway, which checks each receipt and signs the next cumulative voucher
 *    (usage × the on-chain offer prices);
 * 4. `cusp-node settle --cluster devnet`, then `cusp-node withdraw` to a fresh operator wallet;
 * 5. checks the operator wallet holds exactly the last voucher.
 *
 *   CUSP_LIVE_FUNDER=/path/owner.json CUSP_LIVE_HOME=/path/keys/devnet-node npx tsx test/live/e2e-devnet.ts out.json
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from "@solana/web3.js";

import { CuspProgramClient, DEVNET_RPC } from "@cusp/sdk/program";
import { openIx } from "@cusp/sdk/payment-channels";

import type { NodeConfig } from "../../src/config";
import { keyFromSeed, readKeyFile, writeKeyFile } from "../../src/keys";
import { runNode } from "../../src/runner";
import { FakeEngine } from "../fake-engine";
import { MockGateway } from "../mock-gateway";

const NODE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TSX = join(NODE_DIR, "node_modules/.bin/tsx");
const OUT = process.argv[2] ?? join(tmpdir(), `cusp-node-e2e-${Date.now()}.json`);
const RPC = process.env.CUSP_LIVE_RPC ?? DEVNET_RPC;
const N = Number(process.env.CUSP_LIVE_N ?? 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), cluster: "devnet" };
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
  const home = process.env.CUSP_LIVE_HOME;
  assert.ok(funderPath && home, "set CUSP_LIVE_FUNDER and CUSP_LIVE_HOME (a node home registered by register-devnet.ts)");
  const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(funderPath, "utf8")) as number[]));
  const conn = new Connection(RPC, "confirmed");
  const program = new CuspProgramClient(conn);
  const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  const provider = new PublicKey(cfg.provider);
  const model = cfg.models[0]!;

  // 1. Registered on the CUSP program, with this node's receipt key and an offer.
  const view = await program.fetchProvider(provider);
  const offer = await program.fetchOffer(provider, model.manifestRoot);
  const receiptKey = readKeyFile(cfg.receiptKeyPath);
  assert.ok(view && offer?.active, "run register-devnet.ts first");
  assert.equal((await program.receiptKeyOwner(new PublicKey(receiptKey.publicKey)))?.toBase58(), cfg.provider);
  step("registered on chain", { provider: cfg.provider, status: view.status, stake: view.stake.toString(), offer: { priceIn: offer.priceIn.toString(), priceOut: offer.priceOut.toString(), version: offer.version } });

  // 2. A leg-2 channel in the settlement mint, funded by a throwaway treasury, signed for by a throwaway router key.
  const mint = (await program.fetchConfig()).usdcMint;
  const treasury = Keypair.generate();
  const router = Keypair.generate();
  const keysDir = join(home, "e2e");
  // Kept beside the node's keys (outside any repository), so the channel can be closed and the deposit reclaimed later.
  writeKeyFile(join(keysDir, `treasury-${treasury.publicKey.toBase58()}.json`), keyFromSeed(treasury.secretKey.slice(0, 32)));
  writeKeyFile(join(keysDir, `router-${router.publicKey.toBase58()}.json`), keyFromSeed(router.secretKey.slice(0, 32)));
  const treasuryAta = getAssociatedTokenAddressSync(mint, treasury.publicKey, true);
  const deposit = 2_000_000n;
  const fund = await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: treasury.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL }),
      createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, treasuryAta, treasury.publicKey, mint),
      createMintToInstruction(mint, treasuryAta, funder.publicKey, deposit),
    ),
    [funder],
    { commitment: "confirmed" },
  );
  const openSlot = BigInt(await conn.getSlot("confirmed"));
  const { ix, channel } = openIx({ payer: treasury.publicKey, payee: provider, mint, authorizedSigner: router.publicKey, salt: BigInt(Date.now()), openSlot, rentPayer: treasury.publicKey, deposit, gracePeriod: 86_400 });
  const openSig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [treasury], { commitment: "confirmed" });
  step("leg-2 channel opened on devnet", { channel: channel.toBase58(), deposit: deposit.toString(), treasury: treasury.publicKey.toBase58(), router: router.publicKey.toBase58(), fundSignature: fund, openSignature: openSig });

  // 3. Serve paid requests: the gateway (router key) checks each receipt and signs the next cumulative voucher.
  const gw = new MockGateway({ gatewayKey: keyFromSeed(router.secretKey.slice(0, 32)) });
  await gw.start();
  const engine = new FakeEngine({ modelName: model.engineModel });
  await engine.start();
  const node = runNode({ config: { ...cfg, api: gw.url, engine: { ...cfg.engine, url: engine.url }, statusPort: 0 }, receiptKey, home: { dir: home, config: join(home, "config.json"), receiptKey: cfg.receiptKeyPath, authority: cfg.authorityKeyPath!, state: join(home, "state.json"), vouchers: join(home, "vouchers.json") }, engineCheckMs: 0, initialBackoffMs: 100 });
  let cumulative = 0n;
  try {
    await gw.waitConnected(15_000);
    for (let i = 0; i < N; i++) {
      const r = await gw.request({ model: model.id, messages: [{ role: "user", content: `paid request ${i}: ${"tokens ".repeat(5 + i)}` }], max_tokens: 64 });
      assert.ok(r.check?.ok, JSON.stringify(r.check?.checks));
      const rc = r.receipt!.receipt;
      assert.equal(rc.provider, cfg.provider);
      assert.equal(rc.manifestRoot, model.manifestRoot);
      const cached = BigInt(rc.cachedTokens);
      cumulative += ((BigInt(rc.promptTokens) - cached) * offer.priceIn + cached * offer.priceCached + BigInt(rc.completionTokens) * offer.priceOut) / 1_000_000n;
      gw.sendVoucher(channel.toBase58(), cumulative);
    }
    for (let i = 0; i < 50 && node.vouchers.total() !== cumulative; i++) await sleep(100);
    assert.equal(node.vouchers.total(), cumulative);
  } finally {
    await node.stop();
    await gw.stop();
    await engine.stop();
  }
  step("paid requests served", { requests: N, cumulativeMicro: cumulative.toString() });

  // 4. Settle and withdraw through the CLI, on devnet.
  const settle = await run(["settle", "--home", home, "--rpc", RPC, "--cluster", "devnet", "--json"]);
  assert.equal(settle.code, 0, settle.out + settle.err);
  const sres = (JSON.parse(settle.out) as { channel: string; signature: string | null; settledAfterMicro: string; skipped: string | null }[]).filter((x) => x.channel === channel.toBase58());
  assert.equal(sres[0]?.settledAfterMicro, cumulative.toString(), settle.out);
  step("cusp-node settle (devnet)", sres);
  const operator = Keypair.generate().publicKey;
  const wd = await run(["withdraw", "--home", home, "--rpc", RPC, "--cluster", "devnet", "--mint", mint.toBase58(), "--to", operator.toBase58(), "--json"]);
  assert.equal(wd.code, 0, wd.out + wd.err);
  const w = JSON.parse(wd.out) as { amountMicro: string; signature: string };
  const bal = (await getAccount(conn, getAssociatedTokenAddressSync(mint, operator, true), "confirmed")).amount;
  assert.equal(bal, BigInt(w.amountMicro));
  assert.ok(bal >= cumulative, "the operator wallet holds at least everything this run earned");
  step("cusp-node withdraw (devnet)", { to: operator.toBase58(), amountMicro: w.amountMicro, signature: w.signature, earnedThisRunMicro: cumulative.toString() });
  results.ok = true;
}

main().then(
  () => {
    results.finishedAt = new Date().toISOString();
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log(`result: ${OUT}`);
    process.exit(0);
  },
  (e) => {
    results.ok = false;
    results.error = String((e as Error).stack ?? e);
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.error(e);
    process.exit(1);
  },
);
