/**
 * Leg-1 hub on a local validator running the Foundation payment-channels binary that is live on mainnet (loaded by
 * scripts/sf-payments.sh). Everything here is the Worker code path: CuspPaymentEngine with in-memory ChannelSession
 * cores, the admission check and the settler, over the fetch-based RPC client. No web3.js in the path under test.
 *
 * Scenario (operator mode, a CUSP test mint with 6 decimals and no freeze authority):
 *   1. 8 buyers each open a channel to the lifecycle key, splits [{vault, 10000}], grace 3600 s, signer = operator.
 *   2. Admission reads each account from chain and admits it; the engine attaches it to the buyer's session.
 *   3. 30 holds and captures (signed receipts); the settler claims every channel, 4 settles per transaction.
 *   4. 20 more captures with the threshold out of reach: the 15-minute ceiling triggers the claims.
 *   5. A replayed capture changes nothing; a hold over the deposit is refused.
 *   6. 7 channels close cooperatively (settle_and_seal with the final voucher, then distribute); 1 buyer calls
 *      request_close, and the settler's next tick answers it with settle_and_seal inside the grace.
 *   7. Books: vault received exactly what was billed, each buyer got deposit − billed back, nothing left in escrow.
 *
 *   tsx test/payments/localnet.ts --rpc http://127.0.0.1:18999 --out <dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { ed25519 } from "@noble/curves/ed25519";
import { signReceiptV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";

import { admitChannel, leg1Splits } from "../../src/payments/admission";
import { decodeChannel, openIx, PAYMENT_CHANNELS_PROGRAM, requestCloseIx, TREASURY_OWNER } from "../../src/payments/channels";
import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { formatUsdc } from "../../src/payments/money";
import { Settler, type SettlerEvent } from "../../src/payments/settler";
import {
  associatedTokenAddress,
  concat,
  createAtaIdempotentIx,
  JsonRpc,
  keySigner,
  pubkeyBytes,
  sendAndConfirm,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  u32le,
  u64le,
  u8,
  type Instruction,
  type TxSigner,
} from "../../src/payments/solana";
import { MemoryStorage } from "../../src/payments/storage";
import type { AccountRef, Hold } from "../../src/payments/types";

const { values: args } = parseArgs({ options: { rpc: { type: "string" }, out: { type: "string" }, cluster: { type: "string", default: "localnet" } } });
if (!args.rpc || !args.out) throw new Error("usage: localnet.ts --rpc <url> --out <dir>");
const OUT = args.out;
mkdirSync(OUT, { recursive: true });

const rpc = new JsonRpc(args.rpc);
const USDC = 1_000_000n;
const N_CHANNELS = 8;
const DEPOSIT = 2n * USDC;
const WORST = 300_000n;

const newKey = (): TxSigner & { seed: Uint8Array } => {
  const seed = ed25519.utils.randomPrivateKey();
  return { ...keySigner(seed), seed };
};

const log: string[] = [];
const say = (s: string) => {
  console.log(s);
  log.push(s);
};
const txs: { what: string; signature: string }[] = [];
const record = (what: string, signature: string) => {
  txs.push({ what, signature });
  return signature;
};
const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  checks.push({ name, ok, detail });
  say(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

async function airdrop(to: string, sol: number) {
  const sig = await rpc.requestAirdrop(to, sol * 1e9);
  await rpc.confirm(sig);
}

// --- SPL token instructions the harness needs (mint setup only; the settler never mints).
function createAccountIx(from: string, account: string, lamports: number, space: number, owner: string): Instruction {
  return {
    programId: SYSTEM_PROGRAM,
    keys: [
      { pubkey: from, isSigner: true, isWritable: true },
      { pubkey: account, isSigner: true, isWritable: true },
    ],
    data: concat(u32le(0), u64le(BigInt(lamports)), u64le(BigInt(space)), pubkeyBytes(owner)),
  };
}
const initMint2Ix = (mint: string, authority: string, decimals: number): Instruction => ({
  programId: TOKEN_PROGRAM,
  keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
  data: concat(u8(20), u8(decimals), pubkeyBytes(authority), u8(0)), // no freeze authority
});
const mintToIx = (mint: string, dest: string, authority: string, amount: bigint): Instruction => ({
  programId: TOKEN_PROGRAM,
  keys: [
    { pubkey: mint, isSigner: false, isWritable: true },
    { pubkey: dest, isSigner: false, isWritable: true },
    { pubkey: authority, isSigner: true, isWritable: false },
  ],
  data: concat(u8(7), u64le(amount)),
});

async function main() {
  const t0 = Date.now();
  const lifecycle = newKey(); // leg-1 payee and fee payer
  const operator = newKey(); // signs operator-mode vouchers
  const vault = newKey(); // settlement vault owner
  const mintAuth = newKey();
  const mintKey = newKey();
  const provider = newKey(); // signs receipts
  const buyers = Array.from({ length: N_CHANNELS }, newKey);
  const treasuryOwner = TREASURY_OWNER.mainnet; // the dumped mainnet binary was built with it

  say(`cluster ${args.cluster} at ${args.rpc}; program ${PAYMENT_CHANNELS_PROGRAM}`);
  await airdrop(lifecycle.publicKey, 20);
  await airdrop(mintAuth.publicKey, 5);
  for (const b of buyers) await airdrop(b.publicKey, 1);

  // Test mint: 6 decimals, no freeze authority.
  const mint = mintKey.publicKey;
  const rent = await rpc.getMinimumBalanceForRentExemption(82);
  record("create test mint", await sendAndConfirm(rpc, mintAuth, [createAccountIx(mintAuth.publicKey, mint, rent, 82, TOKEN_PROGRAM), initMint2Ix(mint, mintAuth.publicKey, 6)], [mintKey]));
  const owners = [vault.publicKey, lifecycle.publicKey, treasuryOwner, ...buyers.map((b) => b.publicKey)];
  for (let i = 0; i < owners.length; i += 6) {
    record("create token accounts", await sendAndConfirm(rpc, mintAuth, owners.slice(i, i + 6).map((o) => createAtaIdempotentIx(mintAuth.publicKey, o, mint))));
  }
  for (let i = 0; i < buyers.length; i += 6) {
    record("mint test USDC to buyers", await sendAndConfirm(rpc, mintAuth, buyers.slice(i, i + 6).map((b) => mintToIx(mint, associatedTokenAddress(mint, b.publicKey), mintAuth.publicKey, 10n * USDC))));
  }
  say(`test mint ${mint}: 10 USDC (test value) to each of ${N_CHANNELS} buyers`);

  // --- The engine, admission and settler, as the Worker wires them.
  const backends = memoryBackends({ session: { operatorKey: { seed: operator.seed }, operatorDepositCapMicro: 5n * USDC }, ledger: { routerKey: { seed: operator.seed } } });
  const engine = new CuspPaymentEngine({ backends });
  let clock = Date.now();
  const settlerCfg = { rpc, payee: lifecycle, feePayer: lifecycle, treasuryOwner, settleAtMicro: 1n, maxUnsettledAgeMs: 15 * 60_000, claimsPerTx: 4, now: () => clock };
  const settlerStore = new MemoryStorage();
  let settler = new Settler(settlerStore, settlerCfg);
  const source = engine.voucherSource();
  const policy = { payee: lifecycle.publicKey, vault: vault.publicKey, mint, minGraceSecs: 3600, expectedSigner: operator.publicKey, maxDeposit: 5n * USDC };

  // 1-2. Open and admit.
  const accounts: AccountRef[] = [];
  const channels: string[] = [];
  const splits = leg1Splits(vault.publicKey);
  for (const [i, b] of buyers.entries()) {
    const openSlot = BigInt(await rpc.getSlot());
    const { ix, channel } = openIx({ payer: b.publicKey, payee: lifecycle.publicKey, mint, authorizedSigner: operator.publicKey, salt: BigInt(i + 1), openSlot, rentPayer: b.publicKey, deposit: DEPOSIT, gracePeriod: 3600, splits });
    record(`open channel ${i}`, await sendAndConfirm(rpc, b, [ix]));
    const acct = await rpc.getAccountInfo(channel);
    const adm = admitChannel(decodeChannel(acct!.data), { owner: acct!.owner, address: channel, splits }, policy);
    if (!adm.ok) throw new Error(`admission refused channel ${i}: ${adm.detail.join("; ")}`);
    const account: AccountRef = { id: `buyer-${i}` };
    await engine.attachChannel(account, { address: channel, kind: "operator", signer: operator.publicKey, depositMicro: DEPOSIT.toString() });
    await settler.track(channel, `acct:${account.id}`, splits);
    accounts.push(account);
    channels.push(channel);
  }
  check("open + admission", channels.length === N_CHANNELS, `${N_CHANNELS} channels opened and admitted (deposit ${formatUsdc(DEPOSIT)} each)`);

  // A look-alike refused by admission: 1 s grace.
  {
    const b = buyers[0]!;
    const openSlot = BigInt(await rpc.getSlot());
    const { ix, channel } = openIx({ payer: b.publicKey, payee: lifecycle.publicKey, mint, authorizedSigner: operator.publicKey, salt: 999n, openSlot, rentPayer: b.publicKey, deposit: USDC, gracePeriod: 1, splits });
    record("open 1 s-grace channel (to be refused)", await sendAndConfirm(rpc, b, [ix]));
    const acct = await rpc.getAccountInfo(channel);
    const adm = admitChannel(decodeChannel(acct!.data), { owner: acct!.owner, address: channel, splits }, policy);
    check("admission refuses a 1 s grace", !adm.ok && adm.reasons.includes("grace_too_short"), adm.detail.join("; "));
  }

  // 3-4. Captures.
  const billed = new Map<string, bigint>();
  let n = 0;
  const captureOne = async (k: number) => {
    const account = accounts[k % N_CHANNELS]!;
    const rid = `req-${++n}`;
    const h = await engine.hold(account, rid, WORST);
    if (!h.ok) throw new Error(`hold ${rid} refused: ${h.reason ?? h.code}`);
    const actual = 20_000n + BigInt((n * 7919) % 200_000);
    const receipt = signReceiptV1({ seed: provider.seed }, receiptFor(rid, provider.publicKey));
    const c = await engine.capture(h.hold, actual, receipt);
    billed.set(account.id, (billed.get(account.id) ?? 0n) + BigInt(c.billedMicro));
    return { hold: h.hold, cap: c };
  };
  const tick = async (label: string) => {
    const events = await settler.tick(source);
    for (const e of events) if (e.signature) record(`${label}: ${e.kind} ${e.channels.length} channel(s)`, e.signature);
    return events;
  };
  const settledOnChain = async () => (await rpc.getMultipleAccounts(channels)).map((a) => (a ? decodeChannel(a.data).settled : -1n));

  for (let k = 0; k < 30; k++) await captureOne(k);
  const ev1 = await tick("threshold");
  const settleTxs1 = ev1.filter((e) => e.kind === "settled");
  check("captures 1-30 settled, 4 per tx", settleTxs1.length === 2 && settleTxs1.every((e) => e.channels.length === 4), `${settleTxs1.map((e) => e.channels.length).join(" + ")} settles in ${settleTxs1.length} txs, then ${ev1.filter((e) => e.kind === "distributed").length} distribute tx(s)`);
  const s1 = await settledOnChain();
  check("on-chain settled = billed after round 1", accounts.every((a, i) => s1[i] === billed.get(a.id)), s1.map(String).join(", "));

  settler = new Settler(settlerStore, { ...settlerCfg, settleAtMicro: 100n * USDC });
  let lastCapture: { hold: Hold; cap: Awaited<ReturnType<typeof engine.capture>> } | null = null;
  for (let k = 30; k < 50; k++) lastCapture = await captureOne(k);
  const evEarly = await tick("ceiling (too early)");
  check("no claim under threshold before the ceiling", !evEarly.some((e) => e.kind === "settled"), `${evEarly.length} events`);
  clock += 15 * 60_000;
  const ev2 = await tick("ceiling");
  const settleTxs2 = ev2.filter((e) => e.kind === "settled");
  check("15-minute ceiling claims the rest, 4 per tx", settleTxs2.length === 2 && settleTxs2.every((e) => e.channels.length === 4), `${settleTxs2.map((e) => e.channels.length).join(" + ")} settles`);
  const s2 = await settledOnChain();
  check("on-chain settled = billed after 50 captures", accounts.every((a, i) => s2[i] === billed.get(a.id)), s2.map(String).join(", "));
  check("50 captures", n === 50, `${n} holds captured with signed receipts`);

  // 5. Replay and overspend.
  if (lastCapture) {
    const again = await engine.capture(lastCapture.hold, 1n, signReceiptV1({ seed: provider.seed }, receiptFor(lastCapture.hold.requestId, provider.publicKey)));
    check("replayed capture is a no-op", again.replay === true && again.cumulativeMicro === lastCapture.cap.cumulativeMicro, `cumulative stays ${again.cumulativeMicro}`);
  }
  const big = await engine.hold(accounts[0]!, "too-big", DEPOSIT);
  check("hold over the remaining deposit is refused", !big.ok, big.ok ? "accepted" : `needed ${big.neededMicro}, available ${big.availableMicro}`);

  // One more capture on every channel so the final seal carries a voucher above `settled`.
  for (let k = 0; k < N_CHANNELS; k++) await captureOne(k);

  // 6. Close: 7 cooperative, 1 answered request_close.
  const closeEvents: SettlerEvent[] = [];
  for (let i = 0; i < N_CHANNELS - 1; i++) {
    const evs = await settler.closeNow(channels[i]!, source);
    for (const e of evs) if (e.signature && e.kind !== "distributed") record(`cooperative close ${i}: ${e.kind}`, e.signature);
    closeEvents.push(...evs);
  }
  check("cooperative close carries the final voucher", closeEvents.filter((e) => e.kind === "sealed_with_voucher").length === N_CHANNELS - 1, `${N_CHANNELS - 1} settle_and_seal + distribute`);
  const last = N_CHANNELS - 1;
  record("buyer request_close", await sendAndConfirm(rpc, buyers[last]!, [requestCloseIx(channels[last]!, buyers[last]!.publicKey)]));
  const ev3 = await tick("answer request_close");
  check("request_close answered by settle_and_seal within the grace", ev3.some((e) => e.kind === "close_requested") && ev3.some((e) => e.kind === "sealed_with_voucher"), ev3.map((e) => e.kind).join(", "));

  // 7. Books.
  const totalBilled = [...billed.values()].reduce((a, b) => a + b, 0n);
  const vaultBal = await rpc.getTokenBalance(associatedTokenAddress(mint, vault.publicKey));
  check("vault received exactly what was billed", vaultBal === totalBilled, `vault ${formatUsdc(vaultBal ?? 0n)}, billed ${formatUsdc(totalBilled)}`);
  const refunds: string[] = [];
  let refundsOk = true;
  for (const [i, b] of buyers.entries()) {
    const bal = (await rpc.getTokenBalance(associatedTokenAddress(mint, b.publicKey))) ?? -1n;
    // buyer 0 also opened the refused 1 USDC channel, still open (nobody meters it; the buyer can reclaim it later).
    const expected = 10n * USDC - billed.get(accounts[i]!.id)! - (i === 0 ? USDC : 0n);
    if (bal !== expected) refundsOk = false;
    refunds.push(`${i}: ${formatUsdc(bal)}`);
  }
  check("each buyer got deposit − billed back", refundsOk, refunds.join(", "));
  const after = await rpc.getMultipleAccounts(channels);
  const escrows = await rpc.getMultipleAccounts(channels.map((c) => associatedTokenAddress(mint, c)));
  check("channels distributed, escrows closed", after.every((a) => !a || decodeChannel(a.data).status === "distributed") && escrows.every((e) => e === null), after.map((a) => (a ? decodeChannel(a.data).status : "closed")).join(", "));
  const treasury = await rpc.getTokenBalance(associatedTokenAddress(mint, treasuryOwner));
  check("nothing swept to the treasury", treasury === 0n, `treasury ATA ${formatUsdc(treasury ?? 0n)}`);

  const ok = checks.every((c) => c.ok);
  const result = { ok, cluster: args.cluster, rpc: args.rpc, program: PAYMENT_CHANNELS_PROGRAM, mint, keys: { lifecycle: lifecycle.publicKey, operator: operator.publicKey, vault: vault.publicKey, buyers: buyers.map((b) => b.publicKey) }, channels, captures: n, billedMicro: totalBilled.toString(), checks, transactions: txs, seconds: Math.round((Date.now() - t0) / 1000) };
  writeFileSync(join(OUT, "leg1-localnet.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(OUT, "leg1-localnet.log"), log.join("\n") + "\n");
  say(`${ok ? "all checks passed" : "CHECKS FAILED"}: ${checks.filter((c) => c.ok).length}/${checks.length}, ${txs.length} transactions, ${result.seconds}s. Results in ${OUT}`);
  if (!ok) process.exitCode = 1;
}

function receiptFor(requestId: string, provider: string): ReceiptV1 {
  return {
    v: 1,
    requestId,
    provider,
    signer: provider,
    model: "local/stub",
    manifestRoot: "0".repeat(64),
    quantization: "q4_k_m",
    kvCacheDtype: null,
    engine: "ollama",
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
