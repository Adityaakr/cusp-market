/**
 * Leg 2 end to end on a local validator running the Solana Foundation payment-channels program's mainnet binary
 * (sha256-pinned in sdk/src/payment-channels.ts, cached by scripts/sf-channels.sh). Nothing touches devnet or mainnet.
 *
 * 1. A CUSP treasury opens a leg-2 channel: payee = the node's provider authority, authorized signer = the router key.
 * 2. The node (`runNode`, fake engine) serves requests through the mock gateway; after each checked receipt the mock
 *    gateway signs the next cumulative voucher with the router key (usage × offer price), as `api/` does.
 * 3. `cusp-node earnings --json` shows the vouchers; `cusp-node settle` settles and distributes them on chain.
 * 4. The provider's token balance and the channel's settled amount equal the last voucher, and `earnings --chain`
 *    agrees.
 * 5. `cusp-node withdraw` sends the whole balance to the operator's own wallet.
 *
 *   npx tsx test/live/settle-localnet.ts /path/to/result.json
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createAssociatedTokenAccountIdempotent, createMint, getAccount, getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";

import { openIx, PAYMENT_CHANNELS_MAINNET_SO_SHA256 } from "@cusp/sdk/payment-channels";

import type { NodeConfig } from "../../src/config";
import { keyFromSeed, readKeyFile } from "../../src/keys";
import { runNode } from "../../src/runner";
import { TREASURY_OWNERS } from "../../src/settle";
import { FakeEngine } from "../fake-engine";
import { MockGateway } from "../mock-gateway";

const NODE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TSX = join(NODE_DIR, "node_modules/.bin/tsx");
const PROGRAM = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
const SO = process.env.CUSP_SF_SO ?? join(homedir(), ".cache/cusp", `payment_channels-${PAYMENT_CHANNELS_MAINNET_SO_SHA256}.so`);
const RPC_PORT = Number(process.env.CUSP_LIVE_RPC_PORT ?? 28899);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const OUT = process.argv[2] ?? join(tmpdir(), `cusp-node-settle-${Date.now()}.json`);
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
/** Offer prices in micro-USDC per 1M tokens: large, so the fake engine's few tokens earn visible amounts. */
const PRICE_IN = 2_000_000_000n;
const PRICE_OUT = 6_000_000_000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), program: PROGRAM, binarySha256: PAYMENT_CHANNELS_MAINNET_SO_SHA256 };
const step = (k: string, v: unknown) => {
  results[k] = v;
  console.log(`✓ ${k}`);
};

function run(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(args[0]!, args.slice(1), { cwd: NODE_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("exit", (code) => resolve({ code, out }));
  });
}

async function main(): Promise<void> {
  assert.ok(existsSync(SO), `no payment-channels binary at ${SO}: run scripts/sf-channels.sh once to fetch and pin it`);
  assert.equal(createHash("sha256").update(readFileSync(SO)).digest("hex"), PAYMENT_CHANNELS_MAINNET_SO_SHA256, "binary sha256 does not match the pin");

  const ledger = mkdtempSync(join(tmpdir(), "cusp-node-ledger-"));
  const validator: ChildProcess = spawn("solana-test-validator", ["--reset", "--quiet", "--ledger", ledger, "--rpc-port", String(RPC_PORT), "--faucet-port", String(RPC_PORT + 2), "--gossip-port", String(RPC_PORT + 3), "--dynamic-port-range", `${RPC_PORT + 4}-${RPC_PORT + 200}`, "--bpf-program", PROGRAM, SO], { stdio: "ignore" });
  const gw = new MockGateway();
  const engine = new FakeEngine({ slots: 4 });
  let node: ReturnType<typeof runNode> | null = null;
  try {
    const conn = new Connection(RPC, "confirmed");
    for (let i = 0; ; i++) {
      try {
        await conn.getLatestBlockhash();
        break;
      } catch {
        if (i > 60) throw new Error("validator did not start");
        await sleep(500);
      }
    }
    // Keys: the node's own (from `init`), the CUSP treasury and the router key.
    await gw.start();
    await engine.start();
    const home = mkdtempSync(join(tmpdir(), "cusp-node-home-"));
    const init = await run([TSX, "src/cli.ts", "init", "--home", home, "--api", gw.url, "--engine-url", engine.url, "--status-port", "0"]);
    assert.equal(init.code, 0, init.out);
    const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
    const authority = readKeyFile(cfg.authorityKeyPath!);
    const provider = new PublicKey(cfg.provider);
    const treasury = Keypair.generate();
    const router = Keypair.generate();
    const mintAuthority = Keypair.generate();
    for (const k of [treasury.publicKey, mintAuthority.publicKey, provider]) {
      const sig = await conn.requestAirdrop(k, 2 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
    }
    const mint = await createMint(conn, mintAuthority, mintAuthority.publicKey, null, 6, undefined, { commitment: "confirmed" });
    const treasuryAta = await createAssociatedTokenAccountIdempotent(conn, treasury, mint, treasury.publicKey, { commitment: "confirmed" });
    await mintTo(conn, mintAuthority, mint, treasuryAta, mintAuthority, 10_000_000n, [], { commitment: "confirmed" });
    step("localnet ready", { rpc: RPC, mint: mint.toBase58(), provider: provider.toBase58(), router: router.publicKey.toBase58() });

    // 1. The treasury opens the provider's leg-2 channel (grace 24 h, deposit 5 test USDC).
    const openSlot = BigInt(await conn.getSlot("confirmed"));
    const { ix, channel } = openIx({ payer: treasury.publicKey, payee: provider, mint, authorizedSigner: router.publicKey, salt: BigInt(Date.now()), openSlot, rentPayer: treasury.publicKey, deposit: 5_000_000n, gracePeriod: 86_400 });
    const openSig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [treasury], { commitment: "confirmed" });
    step("leg-2 channel opened", { channel: channel.toBase58(), signature: openSig, deposit: "5000000" });

    // 2. Serve requests; the gateway (router key) signs a cumulative voucher after each checked receipt.
    const routerKey = keyFromSeed(router.secretKey.slice(0, 32));
    const gwSigned = new MockGateway({ gatewayKey: routerKey });
    await gw.stop();
    await gwSigned.start(gw.port);
    node = runNode({ config: cfg, receiptKey: readKeyFile(cfg.receiptKeyPath), home: { dir: home, config: join(home, "config.json"), receiptKey: cfg.receiptKeyPath, authority: cfg.authorityKeyPath!, state: join(home, "state.json"), vouchers: join(home, "vouchers.json") }, engineCheckMs: 0, initialBackoffMs: 100 });
    await gwSigned.waitConnected(15_000);
    let cumulative = 0n;
    const served: { requestId: string; promptTokens: number; completionTokens: number; shareMicro: string; cumulative: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await gwSigned.request({ model: cfg.models[0]!.id, messages: [{ role: "user", content: `request ${i} ${"word ".repeat(i * 3)}` }], max_tokens: 32 });
      assert.ok(r.check?.ok, JSON.stringify(r.check?.checks));
      const rc = r.receipt!.receipt;
      const share = (BigInt(rc.promptTokens) * PRICE_IN + BigInt(rc.completionTokens) * PRICE_OUT) / 1_000_000n;
      cumulative += share;
      gwSigned.sendVoucher(channel.toBase58(), cumulative);
      served.push({ requestId: rc.requestId, promptTokens: rc.promptTokens, completionTokens: rc.completionTokens, shareMicro: share.toString(), cumulative: cumulative.toString() });
    }
    for (let i = 0; i < 50 && node.vouchers.total() !== cumulative; i++) await sleep(100);
    assert.equal(node.vouchers.total(), cumulative);
    await node.stop();
    node = null;
    step("vouchers received for served requests", { served, cumulative: cumulative.toString() });

    // 3. What the operator sees, then settle through the CLI.
    const earn = JSON.parse((await run([TSX, "src/cli.ts", "earnings", "--home", home, "--json"])).out) as { total: string; unsettled: string };
    assert.equal(earn.total, cumulative.toString());
    assert.equal(earn.unsettled, cumulative.toString());
    const settle = await run([TSX, "src/cli.ts", "settle", "--home", home, "--rpc", RPC, "--cluster", "localnet-mainnet-binary", "--json"]);
    assert.equal(settle.code, 0, settle.out);
    const sres = JSON.parse(settle.out) as { channel: string; signature: string; settledAfterMicro: string }[];
    assert.equal(sres[0]!.settledAfterMicro, cumulative.toString());
    step("cusp-node settle", sres);

    // 4. On chain: the provider was paid exactly the last voucher; the channel's settled amount agrees.
    const providerAta = getAssociatedTokenAddressSync(mint, provider, true);
    const bal = (await getAccount(conn, providerAta, "confirmed")).amount;
    assert.equal(bal, cumulative, "provider token balance equals the last voucher");
    const again = await run([TSX, "src/cli.ts", "settle", "--home", home, "--rpc", RPC, "--cluster", "localnet-mainnet-binary", "--json"]);
    assert.match(again.out, /already settled/);
    const chain = await run([TSX, "src/cli.ts", "earnings", "--home", home, "--rpc", RPC, "--chain"]);
    assert.match(chain.out, /unsettled 0\.000000/);
    step("provider paid exactly the vouchers", { providerTokenAccount: providerAta.toBase58(), balanceMicro: bal.toString(), earnings: chain.out.trim().split("\n"), resettle: "already settled" });
    // 5. Withdraw to the operator's own wallet.
    const operatorWallet = Keypair.generate().publicKey;
    const wd = await run([TSX, "src/cli.ts", "withdraw", "--home", home, "--rpc", RPC, "--cluster", "localnet-mainnet-binary", "--mint", mint.toBase58(), "--to", operatorWallet.toBase58(), "--json"]);
    assert.equal(wd.code, 0, wd.out);
    const wres = JSON.parse(wd.out) as { amountMicro: string; signature: string };
    assert.equal(wres.amountMicro, cumulative.toString());
    const walletBal = (await getAccount(conn, getAssociatedTokenAddressSync(mint, operatorWallet, true), "confirmed")).amount;
    assert.equal(walletBal, cumulative, "the operator wallet holds everything earned");
    assert.equal((await getAccount(conn, providerAta, "confirmed")).amount, 0n);
    step("cusp-node withdraw", { to: operatorWallet.toBase58(), amountMicro: wres.amountMicro, signature: wres.signature, walletBalanceMicro: walletBal.toString() });
    assert.equal(TREASURY_OWNERS["localnet-mainnet-binary"], "Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP");
    void authority;
    results.ok = true;
  } catch (e) {
    results.ok = false;
    results.error = String((e as Error).stack ?? e);
    throw e;
  } finally {
    await node?.stop();
    await gw.stop().catch(() => undefined);
    await engine.stop();
    validator.kill("SIGINT");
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
