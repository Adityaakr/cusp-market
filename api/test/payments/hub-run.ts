/**
 * The whole two-leg hub through the settlement loop (`OpsCore`, what the `PaymentsOps` Durable Object runs on its
 * alarm), on a local validator or on devnet. The provider journey from "serve" to "withdraw":
 *
 *   1. A buyer opens an operator-mode channel to the lifecycle key (splits 100% to the vault); admission reads it from
 *      chain and the engine attaches it; the loop starts tracking it.
 *   2. Paid requests: hold, signed receipt, capture; each served request credits the provider (price minus the fee).
 *   3. One loop pass: leg 2 opens the provider's channel (treasury → provider, router-key signer) and leg 1 claims the
 *      buyer's vouchers into the vault.
 *   4. The provider pulls its voucher (GET /v1/node/vouchers, signed with its receipt key) and settles and
 *      distributes itself: the money lands in the provider's own wallet.
 *   5. More requests; the provider withdraws by closing (settle_and_seal + distribute); the next pass's close-watch
 *      marks the channel closed and the unspent deposit is back in the treasury.
 *   6. The buyer calls request_close; the next pass answers with settle_and_seal inside the grace and distributes.
 *   7. Books: vault = billed, provider = credited, buyer = 10 − billed, treasury = 20 − credited.
 *
 * Localnet: `--rpc http://127.0.0.1:19999` (airdrops). Devnet: `--rpc <devnet url> --cluster devnet --funder <keypair
 * json> --keys <dir>`: run keys are written to <dir> (keep it outside the repo) and funded from the funder with at
 * most --budget SOL (default 0.15); leftovers go back to the funder at the end.
 *
 *   tsx test/payments/hub-run.ts --rpc <url> --out <dir> [--cluster devnet --funder <file> --keys <dir>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { signReceiptV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";

import { admitChannel, leg1Splits } from "../../src/payments/admission";
import { decodeChannel, openIx, PAYMENT_CHANNELS_PROGRAM, requestCloseIx, TREASURY_OWNER } from "../../src/payments/channels";
import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { Leg2Operator, providerClaimIxs } from "../../src/payments/leg2";
import { formatUsdc } from "../../src/payments/money";
import { handleNodeVouchers, type NodeVouchersBody } from "../../src/payments/node-vouchers";
import { OpsCore, type OpsReport } from "../../src/payments/ops-core";
import { signRequest } from "../../src/payments/request-auth";
import { Settler } from "../../src/payments/settler";
import { associatedTokenAddress, concat, keySigner, pubkeyBytes, sendAndConfirm, SYSTEM_PROGRAM, u32le, u64le, type Instruction } from "../../src/payments/solana";
import { MemoryStorage } from "../../src/payments/storage";
import type { AccountRef } from "../../src/payments/types";

import { mintToIx, newKey, Run, USDC, type Key } from "./localnet-kit";

const { values: args } = parseArgs({
  options: {
    rpc: { type: "string" },
    out: { type: "string" },
    cluster: { type: "string", default: "localnet" },
    funder: { type: "string" },
    keys: { type: "string" },
    budget: { type: "string", default: "0.15" },
    reuse: { type: "boolean", default: false },
  },
});
if (!args.rpc || !args.out) throw new Error("usage: hub-run.ts --rpc <url> --out <dir> [--cluster devnet --funder <keypair.json> --keys <dir>]");
if (args.cluster === "mainnet") throw new Error("no mainnet runs");
const devnet = args.cluster === "devnet";
if (devnet && (!args.funder || !args.keys)) throw new Error("devnet needs --funder and --keys");
mkdirSync(args.out, { recursive: true });
const run = new Run(args.rpc);
const rpc = run.rpc;
const FEE_BPS = 200n;
const DEPOSIT = 2n * USDC;
const WORST = 200_000n;
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

const transferIx = (from: string, to: string, lamports: bigint): Instruction => ({
  programId: SYSTEM_PROGRAM,
  keys: [
    { pubkey: from, isSigner: true, isWritable: true },
    { pubkey: to, isSigner: false, isWritable: true },
  ],
  data: concat(u32le(2), u64le(lamports)),
});

function loadKeypairFile(path: string): Key {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]);
  const seed = bytes.slice(0, 32);
  return { ...keySigner(seed), seed };
}

async function main() {
  const t0 = Date.now();
  const names = ["lifecycle", "operator", "vault", "treasury", "router", "provider", "node", "buyer", "mintAuth"] as const;
  // --reuse: the keys of an earlier devnet run (already funded), so a rerun spends nothing new.
  const k = Object.fromEntries(names.map((n) => [n, args.reuse ? loadKeypairFile(join(args.keys!, `hub-${n}.json`)) : newKey()])) as Record<(typeof names)[number], Key>;
  const treasuryOwner = devnet ? TREASURY_OWNER.devnet : TREASURY_OWNER.mainnet;
  run.say(`cluster ${args.cluster}; program ${PAYMENT_CHANNELS_PROGRAM}; treasury owner ${treasuryOwner}`);
  const program = await rpc.getAccountInfo(PAYMENT_CHANNELS_PROGRAM);
  if (!program) throw new Error(`payment-channels program not found on ${args.cluster}`);

  // Fund the fee payers.
  const sol: Partial<Record<(typeof names)[number], number>> = { lifecycle: 0.03, treasury: 0.03, provider: 0.02, buyer: 0.03, mintAuth: 0.03 };
  let funder: Key | null = null;
  if (devnet && args.reuse) {
    funder = loadKeypairFile(args.funder!);
    run.say(`reusing funded run keys from ${args.keys}`);
  } else if (devnet) {
    mkdirSync(args.keys!, { recursive: true, mode: 0o700 });
    for (const n of names) writeFileSync(join(args.keys!, `hub-${n}.json`), JSON.stringify([...k[n].seed, ...pubkeyBytes(k[n].publicKey)]), { mode: 0o600 });
    funder = loadKeypairFile(args.funder!);
    const total = Object.values(sol).reduce((a, b) => a + b, 0);
    if (total > Number(args.budget)) throw new Error(`funding ${total} SOL is over the --budget ${args.budget}`);
    const ixs = Object.entries(sol).map(([n, s]) => transferIx(funder!.publicKey, k[n as (typeof names)[number]].publicKey, BigInt(Math.round(s * 1e9))));
    run.record(`fund run keys (${total} SOL from ${funder.publicKey})`, await sendAndConfirm(rpc, funder, ixs));
  } else {
    for (const [n, s] of Object.entries(sol)) await run.airdrop(k[n as (typeof names)[number]].publicKey, Math.max(1, s * 100));
  }
  const mint = await run.testMint(k.mintAuth, [k.vault.publicKey, k.lifecycle.publicKey, treasuryOwner, k.buyer.publicKey, k.treasury.publicKey, k.provider.publicKey], [k.buyer.publicKey], 10n * USDC);
  run.record("mint 20 test USDC to the treasury", await sendAndConfirm(rpc, k.mintAuth, [mintToIx(mint, associatedTokenAddress(mint, k.treasury.publicKey), k.mintAuth.publicKey, 20n * USDC)]));
  run.say(`CUSP test mint ${mint} (6 decimals, no freeze authority): buyer 10, treasury 20`);

  // The engine, the loop and its parts, wired as the Worker wires them (memory storage instead of Durable Objects).
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ session: { operatorKey: { seed: k.operator.seed }, operatorDepositCapMicro: 5n * USDC }, ledger: { routerKey: { seed: k.router.seed }, maxDepositMicro: 3n * USDC, lowWaterMicro: USDC / 2n } }) });
  const ops = new OpsCore(new MemoryStorage(), {
    leg2: { ledger: engine, operator: new Leg2Operator(engine, { rpc, treasury: k.treasury, feePayer: k.treasury, routerSigner: k.router.publicKey, mint, treasuryOwner, maxDepositMicro: 3n * USDC }) },
    leg1: { settler: new Settler(new MemoryStorage(), { rpc, payee: k.lifecycle, feePayer: k.lifecycle, treasuryOwner, settleAtMicro: 500_000n }), source: engine.voucherSource() },
  });
  const pass = async (label: string): Promise<OpsReport> => {
    const r = await ops.pass();
    for (const e of [...r.leg2, ...r.leg1]) {
      if (e.signature) run.record(`${label}: ${e.kind}`, e.signature);
      if (e.kind === "error") run.say(`loop error: ${JSON.stringify(e.detail)}`);
    }
    run.say(`pass "${label}": leg2 [${r.leg2.map((e) => e.kind).join(", ")}], leg1 [${r.leg1.map((e) => e.kind).join(", ")}], providers waiting ${r.providers.length}, channels tracked ${r.channels}`);
    return r;
  };

  // 1. Buyer channel.
  const splits = leg1Splits(k.vault.publicKey);
  const openSlot = BigInt(await rpc.getSlot());
  const { ix, channel } = openIx({ payer: k.buyer.publicKey, payee: k.lifecycle.publicKey, mint, authorizedSigner: k.operator.publicKey, salt: 1n, openSlot, rentPayer: k.buyer.publicKey, deposit: DEPOSIT, gracePeriod: 3600, splits });
  run.record("buyer opens a channel (2 test USDC)", await sendAndConfirm(rpc, k.buyer, [ix]));
  const acct = await rpc.getAccountInfo(channel);
  const adm = admitChannel(decodeChannel(acct!.data), { owner: acct!.owner, address: channel, splits }, { payee: k.lifecycle.publicKey, vault: k.vault.publicKey, mint, minGraceSecs: 3600, expectedSigner: k.operator.publicKey, maxDeposit: 5n * USDC });
  run.check("buyer channel admitted from chain", adm.ok, adm.ok ? channel : adm.detail.join("; "));
  const account: AccountRef = { id: "buyer" };
  await engine.attachChannel(account, { address: channel, kind: "operator", signer: k.operator.publicKey, depositMicro: DEPOSIT.toString() });
  await ops.trackChannel(channel, "acct:buyer", splits);

  // 2. Paid requests.
  let n = 0;
  let billed = 0n;
  let credited = 0n;
  const serve = async (count: number) => {
    for (let i = 0; i < count; i++) {
      const rid = `req-${++n}`;
      const h = await engine.hold(account, rid, WORST);
      if (!h.ok) throw new Error(`hold refused: ${h.reason}`);
      const c = await engine.capture(h.hold, 60_000n + BigInt((n * 7919) % 90_000), signReceiptV1({ seed: k.node.seed }, receiptFor(rid, k.provider.publicKey, k.node.publicKey)));
      billed += BigInt(c.billedMicro);
      const owed = BigInt(c.billedMicro) - (BigInt(c.billedMicro) * FEE_BPS) / 10_000n;
      await engine.creditProvider(k.provider.publicKey, owed, rid);
      credited += owed;
      await ops.wantProvider(k.provider.publicKey); // what ProviderLedger.credit does when there is no channel
    }
  };
  await serve(8);
  run.say(`8 paid requests: billed ${formatUsdc(billed)}, provider credited ${formatUsdc(credited)}`);

  // 3. One pass: leg 2 opens, leg 1 claims.
  const p1 = await pass("first pass");
  const opened = p1.leg2.find((e) => e.kind === "opened");
  run.check("the loop opens the provider's leg-2 channel", !!opened, `channel ${opened?.channel}, deposit ${formatUsdc(BigInt(String(opened?.detail.deposit ?? 0)))}`);
  run.check("the loop claims the buyer's vouchers", p1.leg1.some((e) => e.kind === "settled"), p1.leg1.map((e) => e.kind).join(", "));

  // 4. The provider claims into its own wallet.
  const nonces = new Set<string>();
  const fetchVouchers = async (): Promise<NodeVouchersBody> => {
    const path = "/v1/node/vouchers";
    const req = new Request(`https://api.cusp.test${path}?provider=${k.provider.publicKey}`, { headers: { "x-cusp-auth": signRequest({ seed: k.node.seed }, { method: "GET", path, owner: k.provider.publicKey, channel: null, body: "" }) } });
    const res = await handleNodeVouchers(req, {
      ledger: () => ({ latest: (p) => engine.latestVoucher(p), snapshot: (p) => engine.providerLedger(p) }),
      isProviderSigner: async (p, s) => p === k.provider.publicKey && s === k.node.publicKey,
      useNonce: async (_p, s, nn) => !nonces.has(s + nn) && !!nonces.add(s + nn),
      chain: { mint, treasuryOwner, cluster: args.cluster! },
    });
    if (res.status !== 200) throw new Error(`GET /v1/node/vouchers: ${res.status} ${await res.text()}`);
    return (await res.json()) as NodeVouchersBody;
  };
  const claim = async (label: string, close: boolean) => {
    const v = (await fetchVouchers()).voucher;
    if (!v) throw new Error("no voucher");
    const state = decodeChannel((await rpc.getAccountInfo(v.channel))!.data);
    run.record(label, await sendAndConfirm(rpc, k.provider, providerClaimIxs(v, state, { provider: k.provider.publicKey, treasuryOwner, close })));
    return v;
  };
  await claim("provider settles + distributes its voucher", false);
  const paid1 = await run.balance(mint, k.provider.publicKey);
  run.check("provider's wallet holds what it was credited", paid1 === credited, `${formatUsdc(paid1)} = credited ${formatUsdc(credited)}`);

  // 5. More work, then the provider withdraws by closing; the loop's close-watch finishes it.
  await serve(4);
  await pass("pass after more requests");
  const treasuryBefore = await run.balance(mint, k.treasury.publicKey);
  const last = await claim("provider withdraws: settle_and_seal + distribute", true);
  const paid2 = await run.balance(mint, k.provider.publicKey);
  run.check("withdraw: the provider holds everything credited", paid2 === credited && BigInt(last.cumulative) === credited, `${formatUsdc(paid2)} = credited ${formatUsdc(credited)}`);
  const p3 = await pass("close-watch");
  const refund = (await run.balance(mint, k.treasury.publicKey)) - treasuryBefore;
  run.check("close-watch marks the leg-2 channel closed, unspent deposit back in the treasury", p3.leg2.some((e) => e.kind === "provider_closed") && refund > 0n && !p3.providers.includes(k.provider.publicKey), `refund ${formatUsdc(refund)}; provider ${p3.providers.length ? "still" : "no longer"} on the work list`);

  // 6. Buyer request_close; the loop answers.
  run.record("buyer request_close", await sendAndConfirm(rpc, k.buyer, [requestCloseIx(channel, k.buyer.publicKey)]));
  const p4 = await pass("answer request_close");
  run.check("request_close answered with settle_and_seal and distributed", p4.leg1.some((e) => e.kind === "sealed_with_voucher") && p4.leg1.some((e) => e.kind === "distributed"), p4.leg1.map((e) => e.kind).join(", "));

  // 7. Books.
  const vault = await run.balance(mint, k.vault.publicKey);
  const buyer = await run.balance(mint, k.buyer.publicKey);
  const provider = await run.balance(mint, k.provider.publicKey);
  const treasury = await run.balance(mint, k.treasury.publicKey);
  run.check("books: vault = billed", vault === billed, `vault ${formatUsdc(vault)}, billed ${formatUsdc(billed)}`);
  run.check("books: buyer = 10 − billed", buyer === 10n * USDC - billed, `buyer ${formatUsdc(buyer)}`);
  run.check("books: treasury = 20 − provider paid; provider = credited", treasury === 20n * USDC - provider && provider === credited, `treasury ${formatUsdc(treasury)}, provider ${formatUsdc(provider)}`);
  run.check("books: CUSP's take = billed − credited", vault - provider === billed - credited, `margin ${formatUsdc(vault - provider)} on ${formatUsdc(billed)} billed (fee ${FEE_BPS} bps)`);

  if (funder) {
    // Leftover SOL back to the funder (keep 0 lamports: every run key is throwaway).
    for (const n of Object.keys(sol) as (typeof names)[number][]) {
      const bal = BigInt(await rpc.getBalance(k[n].publicKey));
      if (bal > 5_000n) run.record(`return ${n} SOL to the funder`, await sendAndConfirm(rpc, k[n], [transferIx(k[n].publicKey, funder.publicKey, bal - 5_000n)]));
    }
  }

  const result = {
    ok: run.ok,
    cluster: args.cluster,
    program: PAYMENT_CHANNELS_PROGRAM,
    mint,
    keys: Object.fromEntries(names.map((nn) => [nn, k[nn].publicKey])),
    buyerChannel: channel,
    providerChannel: opened?.channel ?? null,
    billedMicro: billed.toString(),
    creditedMicro: credited.toString(),
    checks: run.checks,
    transactions: run.txs.map((t) => ({ ...t, ...(devnet ? { explorer: explorer(t.signature) } : {}) })),
    seconds: Math.round((Date.now() - t0) / 1000),
  };
  writeFileSync(join(args.out!, `hub-${args.cluster}.json`), JSON.stringify(result, null, 2));
  writeFileSync(join(args.out!, `hub-${args.cluster}.log`), run.log.join("\n") + "\n");
  run.say(`${run.ok ? "all checks passed" : "CHECKS FAILED"}: ${run.checks.filter((c) => c.ok).length}/${run.checks.length}, ${run.txs.length} transactions, ${result.seconds}s`);
  if (!run.ok) process.exitCode = 1;
}

function receiptFor(requestId: string, provider: string, signer: string): ReceiptV1 {
  return {
    v: 1,
    requestId,
    provider,
    signer,
    model: "local/stub",
    manifestRoot: "0".repeat(64),
    quantization: "q4_k_m",
    kvCacheDtype: null,
    engine: "stub",
    engineVersion: null,
    gpuClass: null,
    servedVia: "self",
    upstream: null,
    sampling: { temperature: 0, top_p: 1, top_k: null, max_tokens: 64, seed: 0 },
    requestHash: "0".repeat(64),
    responseHash: "0".repeat(64),
    promptTokens: 10,
    completionTokens: 20,
    cachedTokens: 0,
    reasoningTokens: 0,
    finishReason: "stop",
    ttftMs: 1,
    latencyMs: 2,
    servedAt: Math.floor(Date.now() / 1000),
    offerVersion: 1,
    nonce: requestId,
  };
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
