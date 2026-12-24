/**
 * The Worker front door paid by the reference `pay` CLI (solana-foundation/pay), on a local validator running the
 * mainnet payment-channels binary (scripts/sf-payments.sh --steps front-door). Everything CUSP-side runs in
 * `wrangler dev`: the test Worker (test/payments/worker) with the real AccountLedger, ProviderLedger and PaymentsOps
 * Durable Objects and the real FrontDoor.
 *
 *   1. A bare request gets a 402 carrying every offer (MPP session, x402 exact, x402 batch-settlement).
 *   2. `pay --mpp curl`: pay opens a channel to the lifecycle key, CUSP co-signs it, the call is served with a
 *      Payment-Receipt; the channel on chain has CUSP's terms (payee, operator signer, 100% to the vault, 3600 s).
 *   3. `pay --x402 curl`: one TransferChecked of the ceiling to the vault, co-signed by CUSP; PAYMENT-RESPONSE.
 *   3b. `pay --x402` against batch-settlement: a client-signed deposit opens a channel (CUSP co-signs), the first
 *      client voucher pays the request.
 *   4. POST /ops/run: the settlement loop claims the MPP and batch channels into the vault (one transaction) and opens
 *      the provider's leg-2 channel.
 *   5. The provider pulls its voucher (GET /v1/node/vouchers, signed) and claims it into its own wallet.
 *   6. Books: vault = MPP billed + exact paid + batch charged; each payer paid exactly that; provider = credited.
 *
 *   tsx test/payments/front-door-worker.ts --rpc <url> --out <dir> --pay <bin> [--port 18797]
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { encodeBase58 } from "@cusp/sdk/base58";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { decodeChannel, splitsHash, TREASURY_OWNER } from "../../src/payments/channels";
import { leg1Splits } from "../../src/payments/admission";
import { providerClaimIxs } from "../../src/payments/leg2";
import { formatUsdc } from "../../src/payments/money";
import type { NodeVouchersBody } from "../../src/payments/node-vouchers";
import type { OpsReport } from "../../src/payments/ops-core";
import { signRequest } from "../../src/payments/request-auth";
import { associatedTokenAddress, createAtaIdempotentIx, keySigner, pubkeyBytes, sendAndConfirm } from "../../src/payments/solana";
import { fromB64, fromB64url, utf8 } from "../../src/payments/wire";

import { mintToIx, newKey, Run, USDC, type Key } from "./localnet-kit";

const MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const { values: args } = parseArgs({ options: { rpc: { type: "string" }, out: { type: "string" }, pay: { type: "string" }, "usdc-authority": { type: "string" }, port: { type: "string", default: "18797" } } });
if (!args.rpc || !args.out || !args.pay || !args["usdc-authority"]) throw new Error("usage: front-door-worker.ts --rpc <url> --out <dir> --pay <bin> --usdc-authority <hex file>");
const OUT = args.out;
mkdirSync(OUT, { recursive: true });
const run = new Run(args.rpc);
const rpc = run.rpc;
const BASE = `http://127.0.0.1:${args.port}`;
const PRICE = 50n;

const hex = (k: Key) => bytesToHex(k.seed);
const secret64 = (k: Key) => encodeBase58(Uint8Array.from([...k.seed, ...pubkeyBytes(k.publicKey)]));

function spawnLogged(cmd: string, argv: string[], env: NodeJS.ProcessEnv, log: string): ChildProcess {
  const child = spawn(cmd, argv, { env, stdio: ["ignore", "pipe", "pipe"] });
  let buf = "";
  child.stdout!.on("data", (d) => (buf += d));
  child.stderr!.on("data", (d) => (buf += d));
  child.on("close", () => writeFileSync(log, buf));
  return child;
}

function runPay(name: string, who: Key, protocol: "--mpp" | "--x402", body: string, query = ""): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const home = join(OUT, `pay-home-${name}`);
  mkdirSync(join(home, ".config", "pay"), { recursive: true });
  const acct = `        keystore: ephemeral\n        auth_required: false\n        active: true\n        pubkey: ${who.publicKey}\n        secret_key_b58: ${secret64(who)}\n`;
  writeFileSync(join(home, ".config", "pay", "accounts.yml"), `version: 2\naccounts:\n  devnet:\n    e2e:\n${acct}  localnet:\n    e2e:\n${acct}`, { mode: 0o600 });
  const argv = [protocol, "--yolo-upto", "5", "curl", "-s", "-i", "-X", "POST", "-H", "content-type: application/json", "-d", body, `${BASE}/v1/chat/completions${query}`];
  return new Promise((resolve) => {
    const child = spawn(args.pay!, argv, { env: { PATH: process.env.PATH, HOME: home, PAY_RPC_URL: args.rpc, NO_DNA: "1", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.on("close", (status) => {
      clearTimeout(timer);
      writeFileSync(join(OUT, `pay-${name}.log`), `$ pay ${argv.join(" ")}\n--- exit ${status}\n--- stdout\n${stdout}\n--- stderr\n${stderr}\n`);
      resolve({ status, stdout, stderr });
    });
  });
}

const statusOf = (raw: string) => [...raw.matchAll(/^HTTP\/[\d.]+ (\d{3})/gm)].map((m) => Number(m[1])).pop() ?? 0;
const headerOf = (raw: string, name: string) => raw.match(new RegExp(`^${name}:\\s*(.+?)\\r?$`, "gim"))?.pop()?.replace(new RegExp(`^${name}:\\s*`, "i"), "").trim();
const body = (content: string) => JSON.stringify({ model: "local/stub", messages: [{ role: "user", content }], max_tokens: 32 });

async function main() {
  const t0 = Date.now();
  const k = { lifecycle: newKey(), operator: newKey(), router: newKey(), treasury: newKey(), vault: newKey(), provider: newKey(), mintAuth: newKey(), mppPayer: newKey(), x402Payer: newKey(), batchPayer: newKey() };
  const treasuryOwner = TREASURY_OWNER.mainnet; // the dumped mainnet binary was built with it
  for (const key of [k.lifecycle, k.treasury, k.mintAuth, k.mppPayer, k.x402Payer, k.batchPayer, k.provider]) await run.airdrop(key.publicKey, 5);
  // The validator holds a local mint at the USDC address (local-usdc.ts); pay auto-pays only known stablecoins.
  const seedHex = readFileSync(args["usdc-authority"]!, "utf8").trim();
  const usdcAuth: Key = { ...keySigner(hexToBytes(seedHex)), seed: hexToBytes(seedHex) };
  await run.airdrop(usdcAuth.publicKey, 2);
  const mint = MAINNET_USDC;
  const owners = [k.vault.publicKey, k.lifecycle.publicKey, treasuryOwner, k.treasury.publicKey, k.provider.publicKey, k.mppPayer.publicKey, k.x402Payer.publicKey, k.batchPayer.publicKey];
  run.record("create token accounts", await sendAndConfirm(rpc, usdcAuth, owners.map((o) => createAtaIdempotentIx(usdcAuth.publicKey, o, mint))));
  run.record("mint local USDC", await sendAndConfirm(rpc, usdcAuth, [k.mppPayer, k.x402Payer, k.batchPayer, k.treasury].map((o) => mintToIx(mint, associatedTokenAddress(mint, o.publicKey), usdcAuth.publicKey, 10n * USDC))));
  run.say(`local USDC ${mint}; lifecycle ${k.lifecycle.publicKey}, operator ${k.operator.publicKey}, vault ${k.vault.publicKey}, provider ${k.provider.publicKey}`);

  const envFile = join(OUT, "worker.env");
  writeFileSync(
    envFile,
    Object.entries({
      SOLANA_RPC_URL: args.rpc,
      LIFECYCLE_KEY: hex(k.lifecycle),
      OPERATOR_KEY: hex(k.operator),
      ROUTER_KEY: hex(k.router),
      TREASURY_KEY: hex(k.treasury),
      STUB_PROVIDER_KEY: hex(k.provider),
      PAYMENTS_VAULT: k.vault.publicKey,
      LEG2_MINT: mint,
      PC_TREASURY_OWNER: treasuryOwner,
      PAYMENTS_CLUSTER: "localnet",
      CHALLENGE_SECRET: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
      PRICE_PER_TOKEN_MICRO: PRICE.toString(),
      PAYMENTS_SETTLE_AT_MICRO: "1",
      LEG2_MAX_DEPOSIT_MICRO: "3000000",
    })
      .map(([a, b]) => `${a}=${b}`)
      .join("\n") + "\n",
    { mode: 0o600 },
  );
  const wrangler = spawnLogged(
    join(process.cwd(), "node_modules/.bin/wrangler"),
    ["dev", "--config", "test/payments/worker/wrangler.jsonc", "--env-file", envFile, "--port", args.port!, "--ip", "127.0.0.1", "--persist-to", join(OUT, "wrangler-state"), "--local", "--show-interactive-dev-session=false"],
    { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    join(OUT, "wrangler.log"),
  );
  try {
    let last = "";
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(`${BASE}/ops/status`);
        if (r.ok) break;
        last = `HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`;
      } catch (e) {
        last = e instanceof Error ? e.message : String(e);
      }
      if (wrangler.exitCode !== null) throw new Error(`wrangler dev exited (${wrangler.exitCode}); see wrangler.log`);
      if (i > 360) throw new Error(`wrangler dev did not come up in 180 s (${last}); see wrangler.log`);
      await new Promise((r) => setTimeout(r, 500));
    }
    run.say(`wrangler dev is serving the test Worker at ${BASE}`);
    const before = { mpp: await run.balance(mint, k.mppPayer.publicKey), x402: await run.balance(mint, k.x402Payer.publicKey), vault: await run.balance(mint, k.vault.publicKey) };

    // 1. The 402.
    const bare = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: body("hello") });
    const www = bare.headers.get("www-authenticate") ?? "";
    const pr = bare.headers.get("payment-required");
    const offer = pr ? JSON.parse(utf8(fromB64(pr))) : null;
    const req = JSON.parse(utf8(fromB64url(www.match(/request="([^"]+)"/)?.[1] ?? "")));
    const exactOffer = offer?.accepts?.find((x: { scheme: string }) => x.scheme === "exact");
    const batchOffer = offer?.accepts?.find((x: { scheme: string }) => x.scheme === "batch-settlement");
    run.check(
      "a bare request gets a 402 with MPP session, x402 exact and x402 batch-settlement offers",
      bare.status === 402 && www.includes('intent="session"') && req.methodDetails.voucherSigner === "operator" && req.recipient === k.lifecycle.publicKey && exactOffer?.payTo === k.vault.publicKey && batchOffer?.payTo === k.vault.publicKey && batchOffer?.extra?.feePayer === k.lifecycle.publicKey,
      `MPP recipient ${req.recipient}, grace ${req.methodDetails.gracePeriodSeconds}s, splits ${JSON.stringify(req.methodDetails.distributionSplits)}; exact ${exactOffer?.amount} and batch ${batchOffer?.amount} (withdrawDelay ${batchOffer?.extra?.withdrawDelay}) to ${exactOffer?.payTo}`,
    );
    // 2. pay --mpp.
    const m = await runPay("mpp", k.mppPayer, "--mpp", body("explain payment channels in one line"));
    const mStatus = statusOf(m.stdout);
    const mCharged = BigInt(headerOf(m.stdout, "x-cusp-charged") ?? "0");
    const rcRaw = headerOf(m.stdout, "payment-receipt");
    const rc = rcRaw ? JSON.parse(utf8(fromB64url(rcRaw))) : null;
    run.check("pay --mpp opens a session and gets the completion with a Payment-Receipt", mStatus === 200 && m.stdout.includes("chat.completion") && rc?.status === "success" && rc?.intent === "session" && mCharged > 0n, `HTTP ${mStatus}, charged ${mCharged}, receipt spent ${rc?.spent}${mStatus !== 200 ? `; stderr ${m.stderr.slice(-300)}` : ""}`);
    const mppChannel: string = rc?.reference ?? "";
    const chAcct = mppChannel ? await rpc.getAccountInfo(mppChannel) : null;
    const ch = chAcct ? decodeChannel(chAcct.data) : null;
    const wantHash = splitsHash(leg1Splits(k.vault.publicKey));
    run.check(
      "the MPP channel on chain has CUSP's terms",
      !!ch && ch.payee === k.lifecycle.publicKey && ch.authorizedSigner === k.operator.publicKey && ch.rentPayer === k.lifecycle.publicKey && ch.gracePeriod === 3600 && bytesToHex(ch.distributionHash) === bytesToHex(wantHash),
      ch ? `channel ${mppChannel}: deposit ${formatUsdc(ch.deposit)}, payee lifecycle, signer operator, grace ${ch.gracePeriod}s, splits 100% to the vault` : "channel not found",
    );

    // 3. pay --x402 (exact).
    const x = await runPay("x402-exact", k.x402Payer, "--x402", body("one line on x402"), "?x402=exact");
    const xStatus = statusOf(x.stdout);
    const prsp = headerOf(x.stdout, "payment-response");
    const settle = prsp ? JSON.parse(utf8(fromB64(prsp))) : null;
    const xPaid = BigInt(settle?.amount ?? "0");
    run.check("pay --x402 pays exact and gets the completion with a PAYMENT-RESPONSE", xStatus === 200 && x.stdout.includes("chat.completion") && settle?.success === true && typeof settle.transaction === "string", `HTTP ${xStatus}, paid ${xPaid}, tx ${settle?.transaction}${xStatus !== 200 ? `; stderr ${x.stderr.slice(-300)}` : ""}`);
    if (settle?.transaction) run.record("x402 exact payment (co-signed by CUSP)", settle.transaction);

    // 3b. pay --x402 (batch-settlement, client vouchers): a deposit opens the channel and pays the first request.
    const bBefore = await run.balance(mint, k.batchPayer.publicKey);
    const b = await runPay("x402-batch", k.batchPayer, "--x402", body("one line on batch settlement"), "?x402=batch-settlement");
    const bStatus = statusOf(b.stdout);
    const bRespRaw = headerOf(b.stdout, "payment-response");
    const bResp = bRespRaw ? JSON.parse(utf8(fromB64(bRespRaw))) : null;
    const batchChannel: string = bResp?.extra?.channelState?.channelId ?? "";
    const batchCharged = BigInt(bResp?.extra?.chargedAmount ?? "0");
    run.check(
      "pay --x402 opens a batch-settlement channel with a deposit and gets the completion",
      bStatus === 200 && b.stdout.includes("chat.completion") && bResp?.success === true && batchCharged > 0n && bResp.extra.channelState.chargedCumulativeAmount === batchCharged.toString(),
      `HTTP ${bStatus}, charged ${batchCharged}, channel ${batchChannel}, deposit tx ${bResp?.transaction}${bStatus !== 200 ? `; stderr ${b.stderr.slice(-400)}` : ""}`,
    );
    if (bResp?.transaction) run.record("x402 batch-settlement deposit (open co-signed by CUSP)", bResp.transaction);

    // 4. The settlement loop.
    const pass = (await (await fetch(`${BASE}/ops/run`, { method: "POST" })).json()) as OpsReport;
    for (const e of [...pass.leg2, ...pass.leg1]) if (e.signature) run.record(`loop: ${e.kind}`, e.signature);
    run.check("the loop claims the MPP and batch channels and opens the provider's leg-2 channel", pass.leg1.filter((e) => e.kind === "settled").reduce((n, e) => n + Number(e.detail.count ?? 0), 0) === 2 && pass.leg2.some((e) => e.kind === "opened"), `leg1 [${pass.leg1.map((e) => e.kind).join(", ")}], leg2 [${pass.leg2.map((e) => e.kind).join(", ")}]${pass.leg2.concat(pass.leg1 as never).filter((e) => e.kind === "error").map((e) => ` ${JSON.stringify(e.detail)}`).join("")}`);

    // 5. The provider claims.
    const path = "/v1/node/vouchers";
    const vres = await fetch(`${BASE}${path}?provider=${k.provider.publicKey}`, { headers: { "x-cusp-auth": signRequest({ seed: k.provider.seed }, { method: "GET", path, owner: k.provider.publicKey, channel: null, body: "" }) } });
    const vb = (await vres.json()) as NodeVouchersBody;
    let claimed = false;
    if (vb.voucher) {
      const state = decodeChannel((await rpc.getAccountInfo(vb.voucher.channel))!.data);
      run.record("provider settles + distributes", await sendAndConfirm(rpc, k.provider, providerClaimIxs(vb.voucher, state, { provider: k.provider.publicKey, treasuryOwner })));
      claimed = true;
    }
    const providerBal = await run.balance(mint, k.provider.publicKey);
    run.check("the provider pulls its voucher and claims it into its wallet", claimed && providerBal === BigInt(vb.ledger.owedMicro), `provider ${formatUsdc(providerBal)}, credited ${formatUsdc(BigInt(vb.ledger.owedMicro))}`);

    // 6. Books.
    const after = { mpp: await run.balance(mint, k.mppPayer.publicKey), x402: await run.balance(mint, k.x402Payer.publicKey), vault: await run.balance(mint, k.vault.publicKey) };
    const view = (await (await fetch(`${BASE}/balance?channel=${mppChannel}`)).json()) as { channel?: { spentMicro: string; settledMicro: string; depositMicro: string } };
    const mppBilled = BigInt(view.channel?.spentMicro ?? "-1");
    run.check("books: vault = MPP billed + x402 exact paid + batch charged", after.vault - before.vault === mppBilled + xPaid + batchCharged, `vault +${formatUsdc(after.vault - before.vault)} = MPP ${formatUsdc(mppBilled)} + exact ${formatUsdc(xPaid)} + batch ${formatUsdc(batchCharged)}`);
    const bAfter = await run.balance(mint, k.batchPayer.publicKey);
    const bCh = batchChannel ? decodeChannel((await rpc.getAccountInfo(batchChannel))!.data) : null;
    run.check("books: the batch payer's deposit is escrowed and exactly the charged amount was claimed from it", !!bCh && bBefore - bAfter === bCh.deposit && bCh.settled === batchCharged, `deposit ${formatUsdc(bCh?.deposit ?? 0n)}, settled ${formatUsdc(bCh?.settled ?? 0n)}, charged ${formatUsdc(batchCharged)}`);
    run.check("books: the x402 payer paid exactly the price; the MPP payer's deposit is in escrow less what was claimed", before.x402 - after.x402 === xPaid && before.mpp - after.mpp === (ch?.deposit ?? -1n), `x402 payer −${formatUsdc(before.x402 - after.x402)}, MPP payer −${formatUsdc(before.mpp - after.mpp)} (deposit ${formatUsdc(ch?.deposit ?? 0n)}, ${formatUsdc(mppBilled)} of it claimed)`);
  } finally {
    wrangler.kill("SIGINT");
    await new Promise((r) => setTimeout(r, 1500));
  }
  const result = { ok: run.ok, mint, keys: Object.fromEntries(Object.entries(k).map(([n, v]) => [n, v.publicKey])), checks: run.checks, transactions: run.txs, seconds: Math.round((Date.now() - t0) / 1000) };
  writeFileSync(join(OUT, "front-door-worker.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(OUT, "front-door-worker.log"), run.log.join("\n") + "\n");
  run.say(`${run.ok ? "all checks passed" : "CHECKS FAILED"}: ${run.checks.filter((c) => c.ok).length}/${run.checks.length}, ${run.txs.length} transactions, ${result.seconds}s`);
  if (!run.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
