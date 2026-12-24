/**
 * Leg 2 on a local validator running the mainnet payment-channels binary (scripts/sf-payments.sh): CUSP-funded
 * provider channels, the router key's cumulative vouchers, and the provider claiming its own money.
 *
 *   1. 10 checked responses before any channel: owed, no voucher. The operator opens a channel (treasury → provider,
 *      signer = router key, grace 86400 s, no splits) and the first voucher covers all 10.
 *   2. A response that fails its check is withheld: no voucher moves for it, and crediting it later is refused.
 *   3. The provider fetches GET /v1/node/vouchers (signed with its receipt key) and settles and distributes itself.
 *   4. Headroom runs low: the operator tops up; vouchers continue past the first deposit.
 *   5. Router-key exposure: a deposit over the cap is refused before anything is sent; owed money beyond the cap
 *      stays unvouchered; a voucher the router key signs above the deposit is refused by the program
 *      (VoucherOverDeposit), so a leaked key can take at most the open deposit.
 *   6. The provider closes with settle_and_seal + distribute using an older voucher; the operator's close-watch
 *      sees it, and the next channel's first voucher carries everything signed after that voucher.
 *   7. Books: the provider received exactly what was credited (withheld excluded); the treasury paid nothing else.
 *
 *   tsx test/payments/localnet-leg2.ts --rpc http://127.0.0.1:19999 --out <dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { decodeChannel, PAYMENT_CHANNELS_PROGRAM, PC_ERRORS, settleIxs, TREASURY_OWNER } from "../../src/payments/channels";
import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { Leg2Operator, providerClaimIxs, type Leg2Event } from "../../src/payments/leg2";
import { formatUsdc } from "../../src/payments/money";
import { handleNodeVouchers, type NodeVouchersBody } from "../../src/payments/node-vouchers";
import { signRequest } from "../../src/payments/request-auth";
import { customErrorCode, sendAndConfirm } from "../../src/payments/solana";
import { signChannelVoucher } from "../../src/payments/voucher";

import { newKey, Run, USDC } from "./localnet-kit";

const { values: args } = parseArgs({ options: { rpc: { type: "string" }, out: { type: "string" } } });
if (!args.rpc || !args.out) throw new Error("usage: localnet-leg2.ts --rpc <url> --out <dir>");
mkdirSync(args.out, { recursive: true });
const run = new Run(args.rpc);
const rpc = run.rpc;
const CAP = 5n * USDC;

async function main() {
  const t0 = Date.now();
  const treasury = newKey();
  const router = newKey();
  const provider = newKey(); // provider authority: the leg-2 payee
  const nodeKey = newKey(); // the provider node's receipt key
  const mintAuth = newKey();
  const treasuryOwner = TREASURY_OWNER.mainnet;

  await run.airdrop(treasury.publicKey, 20);
  await run.airdrop(provider.publicKey, 2);
  await run.airdrop(mintAuth.publicKey, 5);
  const mint = await run.testMint(mintAuth, [treasury.publicKey, provider.publicKey, treasuryOwner], [treasury.publicKey], 100n * USDC);
  run.say(`leg 2: treasury ${treasury.publicKey}, router ${router.publicKey}, provider ${provider.publicKey}; test mint ${mint}`);

  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: { seed: router.seed }, maxDepositMicro: CAP, lowWaterMicro: USDC } }) });
  const operator = new Leg2Operator(engine, { rpc, treasury, feePayer: treasury, routerSigner: router.publicKey, mint, treasuryOwner, maxDepositMicro: CAP });
  const nonces = new Set<string>();
  const fetchVouchers = async (): Promise<NodeVouchersBody> => {
    const path = "/v1/node/vouchers";
    const req = new Request(`https://api.cusp.test${path}?provider=${provider.publicKey}`, { headers: { "x-cusp-auth": signRequest({ seed: nodeKey.seed }, { method: "GET", path, owner: provider.publicKey, channel: null, body: "" }) } });
    const res = await handleNodeVouchers(req, {
      ledger: () => ({ latest: (p) => engine.latestVoucher(p), snapshot: (p) => engine.providerLedger(p) }),
      isProviderSigner: async (p, s) => p === provider.publicKey && s === nodeKey.publicKey,
      useNonce: async (_p, s, n) => !nonces.has(s + n) && !!nonces.add(s + n),
      chain: { mint, treasuryOwner, cluster: "localnet" },
    });
    if (res.status !== 200) throw new Error(`GET /v1/node/vouchers: ${res.status} ${await res.text()}`);
    return (await res.json()) as NodeVouchersBody;
  };
  const tick = async (label: string) => {
    const evs = await operator.tick(provider.publicKey);
    for (const e of evs) {
      if (e.signature) run.record(`${label}: ${e.kind}`, e.signature);
      if (e.kind === "error") run.say(`operator error: ${e.detail.message}`);
    }
    return evs;
  };
  /** The provider's own claim: settle (or settle_and_seal) its latest voucher, then distribute. Provider pays the fee. */
  const providerClaim = async (label: string, close = false, voucher?: NodeVouchersBody["voucher"]) => {
    const v = voucher ?? (await fetchVouchers()).voucher;
    if (!v) throw new Error("no voucher to claim");
    const acct = await rpc.getAccountInfo(v.channel);
    const state = decodeChannel(acct!.data);
    return run.record(label, await sendAndConfirm(rpc, provider, providerClaimIxs(v, state, { provider: provider.publicKey, treasuryOwner, close })));
  };

  let credited = 0n;
  let n = 0;
  const credit = async (amount: bigint) => {
    const rid = `req-${++n}`;
    const v = await engine.creditProvider(provider.publicKey, amount, rid);
    credited += amount;
    return { rid, v };
  };

  // 1. Credits before a channel, then the operator opens one.
  for (let i = 0; i < 10; i++) {
    const { v } = await credit(50_000n + BigInt(i) * 1_000n);
    if (v) throw new Error("voucher without a channel");
  }
  const owedBefore = credited;
  const ev1 = await tick("open");
  const opened = ev1.find((e) => e.kind === "opened");
  const ch1 = opened?.channel ?? "";
  const first = await fetchVouchers();
  run.check("operator opens a leg-2 channel for waiting credits", !!opened && first.voucher?.cumulative === owedBefore.toString(), `channel ${ch1}, deposit ${formatUsdc(BigInt(String(opened?.detail.deposit ?? 0)))}, first voucher ${first.voucher?.cumulative}`);
  const st1 = decodeChannel((await rpc.getAccountInfo(ch1))!.data);
  run.check("leg-2 channel shape on chain", st1.payer === treasury.publicKey && st1.payee === provider.publicKey && st1.authorizedSigner === router.publicKey && st1.gracePeriod === 86_400, `payer treasury, payee provider, signer router, grace ${st1.gracePeriod}s`);

  // 2. Withheld.
  const failed = `req-${++n}`;
  await engine.withholdProvider(provider.publicKey, failed, 70_000n, "response hash does not match the receipt");
  const late = await engine.creditProvider(provider.publicKey, 70_000n, failed);
  const afterWithhold = await fetchVouchers();
  run.check("failed check: voucher withheld, later credit refused", late === null && afterWithhold.voucher?.cumulative === owedBefore.toString() && afterWithhold.ledger.withheldMicro === "70000", `cumulative stays ${afterWithhold.voucher?.cumulative}, withheld ${afterWithhold.ledger.withheldMicro}`);
  for (let i = 0; i < 10; i++) await credit(40_000n);

  // 3. The provider settles and distributes its own vouchers.
  await providerClaim("provider settle + distribute");
  const paid1 = await run.balance(mint, provider.publicKey);
  run.check("provider settled and distributed its own vouchers", paid1 === credited, `provider holds ${formatUsdc(paid1)} = credited ${formatUsdc(credited)}`);
  await tick("watch after provider settle");

  // 4. Top-up when headroom runs low.
  const dep1 = st1.deposit;
  while (credited < dep1 - USDC / 2n) await credit(150_000n);
  const ev4 = await tick("top up");
  const topped = ev4.find((e) => e.kind === "topped_up");
  for (let i = 0; i < 4; i++) await credit(150_000n);
  const afterTopUp = await fetchVouchers();
  run.check("operator tops up; vouchers continue past the first deposit", !!topped && BigInt(afterTopUp.voucher!.cumulative) > dep1, `deposit ${formatUsdc(dep1)} → ${formatUsdc(BigInt(String(topped?.detail.deposit ?? 0)))}, voucher ${formatUsdc(BigInt(afterTopUp.voucher!.cumulative))}`);

  // 5. Router-key exposure.
  let refused = "";
  try {
    await engine.attachProviderChannel(provider.publicKey, { address: ch1, depositMicro: (CAP + 1n).toString() });
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  run.check("deposit over the cap is refused", refused.includes("cap"), refused);
  const big = await credit(10n * USDC); // owed far beyond the cap
  const ev5 = await tick("top up to cap");
  const snap5 = await engine.providerLedger(provider.publicKey);
  const st5 = decodeChannel((await rpc.getAccountInfo(ch1))!.data);
  run.check(
    "owed beyond the cap stays unvouchered; deposit never passes the cap",
    st5.deposit <= CAP && BigInt(snap5.channel!.signedMicro) === st5.deposit && BigInt(snap5.unvoucheredMicro) > 0n,
    `deposit ${formatUsdc(st5.deposit)} (cap ${formatUsdc(CAP)}), signed ${formatUsdc(BigInt(snap5.channel!.signedMicro))}, unvouchered ${formatUsdc(BigInt(snap5.unvoucheredMicro))} (events: ${ev5.map((e: Leg2Event) => e.kind).join(",") || "none"}, request ${big.rid})`,
  );
  const forged = signChannelVoucher({ seed: router.seed }, ch1, st5.deposit + 1n);
  let code: number | null = null;
  try {
    await sendAndConfirm(rpc, provider, settleIxs(forged));
  } catch (e) {
    code = customErrorCode(e);
  }
  run.check("router-key voucher above the deposit is refused on chain", code === 235, `program error ${code} (${code !== null ? PC_ERRORS[code] : "none"})`);

  // 6. Provider closes with an older voucher while one credit is unclaimed; close-watch; rollover into channel 2.
  const toClose = afterTopUp.voucher!; // an older voucher: everything signed after it rolls into the next channel
  const preClose = await run.balance(mint, provider.publicKey);
  const treasuryPreClose = await run.balance(mint, treasury.publicKey);
  await providerClaim("provider settle_and_seal + distribute (close)", true, toClose);
  const treasuryRefund = (await run.balance(mint, treasury.publicKey)) - treasuryPreClose;
  const evWatch = await tick("close-watch + reopen");
  const closedEv = evWatch.find((e) => e.kind === "provider_closed");
  const reopened = evWatch.find((e) => e.kind === "opened");
  run.check("provider close: unspent deposit back to the treasury", treasuryRefund === st5.deposit - BigInt(toClose.cumulative), `refund ${formatUsdc(treasuryRefund)} = deposit ${formatUsdc(st5.deposit)} − claimed ${formatUsdc(BigInt(toClose.cumulative))}`);
  run.check("close-watch marks the channel closed and opens the next", !!closedEv && !!reopened && reopened.channel !== ch1, `closed ${closedEv?.channel}, next ${reopened?.channel}`);
  const v2 = await fetchVouchers();
  const owedOnNew = credited - BigInt(toClose.cumulative);
  run.check("the next channel's voucher carries what was unclaimed", v2.voucher?.channel === reopened?.channel && BigInt(v2.voucher!.cumulative) === (owedOnNew < BigInt(String(reopened?.detail.deposit)) ? owedOnNew : BigInt(String(reopened?.detail.deposit))), `cumulative ${formatUsdc(BigInt(v2.voucher!.cumulative))} of ${formatUsdc(owedOnNew)} still owed`);
  await providerClaim("provider settle on channel 2");
  const got = (await run.balance(mint, provider.publicKey)) - preClose;
  const expected = BigInt(toClose.cumulative) - st5.settled + BigInt(v2.voucher!.cumulative);
  run.check("provider received each claim exactly once", got === expected, `received ${formatUsdc(got)} since the close, expected ${formatUsdc(expected)}`);

  // 7. Books.
  const providerTotal = await run.balance(mint, provider.publicKey);
  const treasuryTotal = await run.balance(mint, treasury.publicKey);
  const snap = await engine.providerLedger(provider.publicKey);
  const ch2 = decodeChannel((await rpc.getAccountInfo(reopened!.channel!))!.data);
  const escrow2 = ch2.deposit - ch2.settled;
  run.check("books: treasury out = provider in + open escrow", 100n * USDC - treasuryTotal === providerTotal + escrow2, `treasury paid ${formatUsdc(100n * USDC - treasuryTotal)}, provider ${formatUsdc(providerTotal)}, escrow ${formatUsdc(escrow2)}`);
  run.check("books: provider paid = vouchered, withheld never paid", providerTotal + BigInt(snap.unvoucheredMicro) + (BigInt(snap.channel!.signedMicro) - ch2.settled) === credited && credited === BigInt(snap.owedMicro), `credited ${formatUsdc(credited)}, paid ${formatUsdc(providerTotal)}, unvouchered ${formatUsdc(BigInt(snap.unvoucheredMicro))}, withheld ${formatUsdc(BigInt(snap.withheldMicro))}`);

  const result = { ok: run.ok, program: PAYMENT_CHANNELS_PROGRAM, mint, keys: { treasury: treasury.publicKey, router: router.publicKey, provider: provider.publicKey, node: nodeKey.publicKey }, channels: [ch1, reopened?.channel], creditedMicro: credited.toString(), checks: run.checks, transactions: run.txs, seconds: Math.round((Date.now() - t0) / 1000) };
  writeFileSync(join(args.out!, "leg2-localnet.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(args.out!, "leg2-localnet.log"), run.log.join("\n") + "\n");
  run.say(`${run.ok ? "all checks passed" : "CHECKS FAILED"}: ${run.checks.filter((c) => c.ok).length}/${run.checks.length}, ${run.txs.length} transactions, ${result.seconds}s`);
  if (!run.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
