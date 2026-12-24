/**
 * The whole provider journey on one throwaway local validator, through the real CLI and a stub engine:
 *
 *   init → register (stake, receipt key, offer) → status --chain → admission (checks) → serve paid requests →
 *   leg-2 vouchers at the on-chain offer prices → settle → withdraw → stake unstake (withdraw refused while unbonding)
 *
 * The validator runs two programs, neither built here:
 * - CUSP program v2, the binary deployed on devnet (`solana program dump -u devnet`, a read-only call), loaded as an
 *   upgradeable program whose upgrade authority is a local key, so this script can run `init_config`;
 * - the Solana Foundation payment-channels program, the mainnet binary pinned by sha256 in sdk/src/payment-channels.ts.
 * The settlement mint is a local 6-decimal mint. Nothing is sent to devnet or mainnet. CI runs this (.github/workflows/node.yml).
 *
 *   CUSP_V2_SO=/path/cusp.so CUSP_SF_SO=/path/payment_channels.so npx tsx test/live/journey-localnet.ts out.json
 *
 * With CUSP_NODE_CLI=dist/cusp-node.mjs (after `npm run build`) every CLI step runs the bundle instead of the sources.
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
import { CUSP_V2_PROGRAM_ID, CuspProgramClient, DEVNET_PARAMS, LICENCE } from "@cusp/sdk/program";

import type { NodeConfig } from "../../src/config";
import { keyFromSeed, readKeyFile } from "../../src/keys";
import { runNode } from "../../src/runner";
import { FakeEngine } from "../fake-engine";
import { MockGateway } from "../mock-gateway";

const NODE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TSX = join(NODE_DIR, "node_modules/.bin/tsx");
/** CUSP_NODE_CLI=dist/cusp-node.mjs runs the bundled CLI (what the installer ships) instead of the sources. */
const BUNDLE = process.env.CUSP_NODE_CLI ? join(NODE_DIR, process.env.CUSP_NODE_CLI) : null;
const CHANNELS = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
const SF_SO = process.env.CUSP_SF_SO ?? join(homedir(), ".cache/cusp", `payment_channels-${PAYMENT_CHANNELS_MAINNET_SO_SHA256}.so`);
const V2_SO = process.env.CUSP_V2_SO ?? join(homedir(), ".cache/cusp", "cusp-v2-devnet.so");
const RPC_PORT = Number(process.env.CUSP_LIVE_RPC_PORT ?? 28999);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const OUT = process.argv[2] ?? join(tmpdir(), `cusp-node-journey-${Date.now()}.json`);
const STUB_ROOT = createHash("sha256").update("cusp.node.journey.stub-model.v1").digest("hex");
const MODEL_ID = "cusp-test/journey-stub";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), cluster: "localnet", cli: process.env.CUSP_NODE_CLI ?? "src/cli.ts", programs: { cuspV2: CUSP_V2_PROGRAM_ID.toBase58(), channels: CHANNELS } };
const step = (k: string, v: unknown) => {
  results[k] = v;
  console.log(`✓ ${k}`);
};
const big = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/** `out` is stdout (JSON with --json); `err` is stderr. */
function cli(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = BUNDLE ? spawn(process.execPath, [BUNDLE, ...args], { cwd: NODE_DIR, stdio: ["ignore", "pipe", "pipe"] }) : spawn(TSX, ["src/cli.ts", ...args], { cwd: NODE_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("exit", (code) => resolve({ code, out, err }));
  });
}
const ok = async (args: string[]) => {
  const r = await cli(args);
  assert.equal(r.code, 0, `cusp-node ${args.join(" ")}\n${r.out}${r.err}`);
  return r;
};

async function main(): Promise<void> {
  assert.ok(existsSync(SF_SO), `no payment-channels binary at ${SF_SO}: run scripts/sf-channels.sh once, or set CUSP_SF_SO`);
  assert.equal(createHash("sha256").update(readFileSync(SF_SO)).digest("hex"), PAYMENT_CHANNELS_MAINNET_SO_SHA256, "payment-channels binary does not match the pin");
  assert.ok(existsSync(V2_SO), `no CUSP v2 binary at ${V2_SO}: solana program dump -u devnet ${CUSP_V2_PROGRAM_ID.toBase58()} ${V2_SO}`);
  results.binaries = { cuspV2Sha256: createHash("sha256").update(readFileSync(V2_SO)).digest("hex"), channelsSha256: PAYMENT_CHANNELS_MAINNET_SO_SHA256 };

  const admin = Keypair.generate();
  const ledger = mkdtempSync(join(tmpdir(), "cusp-journey-ledger-"));
  const validator: ChildProcess = spawn(
    "solana-test-validator",
    ["--reset", "--quiet", "--ledger", ledger, "--rpc-port", String(RPC_PORT), "--faucet-port", String(RPC_PORT + 2), "--gossip-port", String(RPC_PORT + 3), "--dynamic-port-range", `${RPC_PORT + 4}-${RPC_PORT + 200}`, "--bpf-program", CHANNELS, SF_SO, "--upgradeable-program", CUSP_V2_PROGRAM_ID.toBase58(), V2_SO, admin.publicKey.toBase58()],
    { stdio: "ignore" },
  );
  const engine = new FakeEngine({ slots: 4, modelName: "journey-stub", timings: { prompt_ms: 1, predicted_per_token_ms: 0.5 } });
  let gw: MockGateway | null = null;
  let node: ReturnType<typeof runNode> | null = null;
  try {
    const conn = new Connection(RPC, "confirmed");
    for (let i = 0; ; i++) {
      try {
        await conn.getLatestBlockhash();
        break;
      } catch {
        if (i > 90) throw new Error("validator did not start");
        await sleep(500);
      }
    }
    const air = async (k: PublicKey, sol = 2) => conn.confirmTransaction(await conn.requestAirdrop(k, sol * LAMPORTS_PER_SOL), "confirmed");
    const treasury = Keypair.generate();
    const router = Keypair.generate();
    for (const k of [admin.publicKey, treasury.publicKey]) await air(k);

    // The program's config, a local settlement mint and the model entry, as the CUSP admin would on devnet.
    const mint = await createMint(conn, admin, admin.publicKey, null, 6, undefined, { commitment: "confirmed" });
    const program = new CuspProgramClient(conn);
    const roles = { operator: admin.publicKey, attestors: [admin.publicKey], claimVerifier: admin.publicKey, pauser: admin.publicKey };
    await sendAndConfirmTransaction(conn, new Transaction().add(await program.initConfig(admin.publicKey, mint, admin.publicKey, roles, DEVNET_PARAMS)), [admin], { commitment: "confirmed" });
    await sendAndConfirmTransaction(conn, new Transaction().add(await program.registerModel(admin.publicKey, { manifestRoot: STUB_ROOT, slug: MODEL_ID, hfRepo: MODEL_ID, hfCommit: "0".repeat(40), weightsRoot: STUB_ROOT, licenceClass: LICENCE.permissive, quantization: "stub" })), [admin], { commitment: "confirmed" });
    step("localnet with CUSP v2 and payment channels", { rpc: RPC, mint: mint.toBase58(), minStake: DEVNET_PARAMS.minStake.toString(), model: MODEL_ID, manifestRoot: STUB_ROOT });

    // 1. Install: init against the stub engine, the gateway stand-in and a catalogue holding the model.
    const g = new MockGateway({ gatewayKey: keyFromSeed(router.secretKey.slice(0, 32)) });
    gw = g;
    await g.start();
    await engine.start();
    const home = mkdtempSync(join(tmpdir(), "cusp-journey-home-"));
    const catalogue = join(home, "catalogue.json");
    writeFileSync(catalogue, JSON.stringify([{ id: MODEL_ID, contextLength: 8192, supports: { tools: true, json: true, reasoning: false }, manifests: [{ root: STUB_ROOT, repo: MODEL_ID, commit: "0".repeat(40), file: null, quantization: "stub", base: null }] }]));
    await ok(["init", "--home", home, "--api", g.url, "--engine-url", engine.url, "--catalogue", catalogue, "--map", `journey-stub=${MODEL_ID}@${STUB_ROOT}`, "--status-port", "0", "--rpc", RPC]);
    const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
    const provider = new PublicKey(cfg.provider);
    await air(provider);
    const providerAta = (await createAssociatedTokenAccountIdempotent(conn, admin, mint, provider, { commitment: "confirmed" })) as PublicKey;
    await mintTo(conn, admin, mint, providerAta, admin, 11_000_000n, [], { commitment: "confirmed" });
    step("installed", { provider: cfg.provider, receiptKey: readKeyFile(cfg.receiptKeyPath).publicKey, engine: cfg.engine.kind, models: cfg.models.map((m) => m.id) });

    // 2. Register: stake, receipt key and offer, from the CLI. Re-running changes only the offer.
    const reg = JSON.parse((await ok(["register", "--home", home, "--rpc", RPC, "--name", "journey", "--stake", "10", "--price-in", "2000", "--price-out", "6000", "--price-cached", "1000", "--json"])).out) as { steps: { what: string; signature: string }[] };
    assert.equal(reg.steps.length, 2);
    const offer = (await program.fetchOffer(provider, STUB_ROOT))!;
    assert.equal(offer.priceIn, 2_000_000_000n);
    const status = (await ok(["status", "--home", home, "--rpc", RPC, "--chain"])).out;
    assert.match(status, /on chain\s+registered, stake 10\.000000 test USDC, 1 receipt key\(s\) incl\. this node's/);
    assert.match(status, /offer\s+cusp-test\/journey-stub: active v1/);
    step("registered", { steps: reg.steps, status: status.trim().split("\n").filter((l) => /on chain|offer/.test(l)) });

    // 3. Admission: the verifier's report, as the node reads it (x-cusp-auth signed by the receipt key).
    node = runNode({ config: cfg, receiptKey: readKeyFile(cfg.receiptKeyPath), home: { dir: home, config: join(home, "config.json"), receiptKey: cfg.receiptKeyPath, authority: cfg.authorityKeyPath!, state: join(home, "state.json"), vouchers: join(home, "vouchers.json") }, engineCheckMs: 0, initialBackoffMs: 100, engineStatsMs: 0 });
    g.storedAdmission = [{ kind: "admission", id: "j1", at: Date.now(), provider: cfg.provider, signer: null, model: MODEL_ID, manifestRoot: STUB_ROOT, passed: true, checks: [{ name: "streaming answer and receipt", ok: true, detail: "receipt verifies against the relayed bytes" }, { name: "canary band", ok: true, detail: "12/12 inside the reference band" }] }];
    await g.waitConnected(15_000);
    const checks = (await ok(["checks", "--home", home])).out;
    assert.match(checks, /^PASS\s+cusp-test\/journey-stub/m);
    step("admitted", checks.trim().split("\n"));

    // 4. Leg 2: the treasury opens the provider's channel; the operator records it on the provider account.
    const treasuryAta = await createAssociatedTokenAccountIdempotent(conn, treasury, mint, treasury.publicKey, { commitment: "confirmed" });
    await mintTo(conn, admin, mint, treasuryAta, admin, 5_000_000n, [], { commitment: "confirmed" });
    const { ix, channel } = openIx({ payer: treasury.publicKey, payee: provider, mint, authorizedSigner: router.publicKey, salt: BigInt(Date.now()), openSlot: BigInt(await conn.getSlot("confirmed")), rentPayer: treasury.publicKey, deposit: 5_000_000n, gracePeriod: 86_400 });
    await sendAndConfirmTransaction(conn, new Transaction().add(ix), [treasury], { commitment: "confirmed" });
    await sendAndConfirmTransaction(conn, new Transaction().add(await program.setLeg2Channel(admin.publicKey, provider, channel)), [admin], { commitment: "confirmed" });
    assert.ok((await program.fetchProvider(provider))!.leg2Channel.equals(channel));
    step("leg-2 channel", { channel: channel.toBase58(), deposit: "5000000" });

    // 5. Serve paid requests: each checked receipt earns usage × the on-chain offer prices, in a cumulative voucher.
    let cumulative = 0n;
    const served: Record<string, unknown>[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await g.request({ model: MODEL_ID, messages: [{ role: "user", content: `paid request ${i}: ${"tokens ".repeat(3 + i)}` }], max_tokens: 32 });
      assert.ok(r.check?.ok, JSON.stringify(r.check?.checks));
      const rc = r.receipt!.receipt;
      assert.equal(rc.manifestRoot, STUB_ROOT);
      assert.equal(typeof rc.prefillMs, "number");
      const cached = BigInt(rc.cachedTokens);
      const share = ((BigInt(rc.promptTokens) - cached) * offer.priceIn + cached * offer.priceCached + BigInt(rc.completionTokens) * offer.priceOut) / 1_000_000n;
      cumulative += share;
      g.sendVoucher(channel.toBase58(), cumulative);
      served.push({ requestId: rc.requestId, prompt: rc.promptTokens, cached: rc.cachedTokens, completion: rc.completionTokens, ttftMs: rc.ttftMs, prefillMs: rc.prefillMs, queueMs: rc.queueMs, shareMicro: share.toString() });
    }
    for (let i = 0; i < 50 && node.vouchers.total() !== cumulative; i++) await sleep(100);
    assert.equal(node.vouchers.total(), cumulative);
    await node.stop();
    node = null;
    step("served paid requests", { served, cumulativeMicro: cumulative.toString() });

    // 6. Settle and withdraw.
    const settle = JSON.parse((await ok(["settle", "--home", home, "--rpc", RPC, "--cluster", "localnet-mainnet-binary", "--json"])).out) as { settledAfterMicro: string; signature: string }[];
    assert.equal(settle[0]!.settledAfterMicro, cumulative.toString());
    const balance = (await getAccount(conn, providerAta, "confirmed")).amount;
    assert.equal(balance, 1_000_000n + cumulative, "the unstaked test USDC plus exactly the vouchers");
    const operator = Keypair.generate().publicKey;
    const wd = JSON.parse((await ok(["withdraw", "--home", home, "--rpc", RPC, "--cluster", "localnet-mainnet-binary", "--mint", mint.toBase58(), "--to", operator.toBase58(), "--json"])).out) as { amountMicro: string };
    assert.equal(BigInt(wd.amountMicro), balance);
    assert.equal((await getAccount(conn, getAssociatedTokenAddressSync(mint, operator, true), "confirmed")).amount, balance);
    step("settled and withdrawn", { settle, withdrawnMicro: wd.amountMicro, to: operator.toBase58() });

    // 7. Leaving: unstake starts the unbonding period; withdrawing before it ends is refused with the date.
    await ok(["stake", "unstake", "10", "--home", home, "--rpc", RPC]);
    const early = await cli(["stake", "withdraw", "--home", home, "--rpc", RPC]);
    assert.notEqual(early.code, 0);
    assert.match(early.err, /unbonds at/);
    const p = (await program.fetchProvider(provider))!;
    assert.equal(p.unbondingAmount, 10_000_000n);
    step("unstaking", { stake: p.stake.toString(), unbonding: p.unbondingAmount.toString(), unbondingAt: new Date(p.unbondingAt * 1000).toISOString(), earlyWithdraw: early.err.trim() });
    results.ok = true;
  } catch (e) {
    results.ok = false;
    results.error = String((e as Error).stack ?? e);
    throw e;
  } finally {
    await node?.stop();
    await gw?.stop().catch(() => undefined);
    await engine.stop();
    validator.kill("SIGINT");
    results.finishedAt = new Date().toISOString();
    writeFileSync(OUT, JSON.stringify(results, big, 2));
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
