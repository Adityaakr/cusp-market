/**
 * Localnet harness for the Solana Foundation payment-channels program, run by scripts/sf-channels.sh.
 *
 *   tsx src/spot/harness.ts prepare --run-dir DIR        # keys and a USDC mint account at the mainnet USDC address
 *   tsx src/spot/harness.ts run --rpc URL --run-dir DIR --so FILE
 *
 * The validator runs the program binary dumped from mainnet (its sha256 is pinned in the SDK), so every result
 * below is about the program buyers actually use. Scenarios:
 *   1. an admitted channel: vouchers, a threshold settle, then the buyer's `requestClose` is answered by
 *      `settleAndSeal` with the best voucher and `distribute`; balances are checked to the micro-dollar;
 *   2-6. admission refusals: self-splits, 1 s grace, wrong payee, look-alike mint, unregistered voucher signer;
 *   and, for the first two, the loss the refusal prevents, shown on the real program.
 * Writes sf-channels-summary.json to the run directory and exits non-zero if any expectation fails.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Connection, Keypair, LAMPORTS_PER_SOL, MAINNET_USDC_MINT, PublicKey } from "@cusp/sdk";
import { airdrop, createLocalUsdc, loadKeypair, loadOrCreateKeypair, mintLocalUsdc, signingKeyOf } from "@cusp/sdk/node";
import {
  decodePcChannel,
  distributeIx,
  getAssociatedTokenAddressSync,
  openIx,
  PAYMENT_CHANNELS_MAINNET_SO_SHA256,
  PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER,
  PAYMENT_CHANNELS_PROGRAM_ID,
  PC_ERRORS,
  pcErrorCode,
  PcChannelStatus,
  requestCloseIx,
  sealIx,
  sendAndConfirmTransaction,
  settleAndSealIxs,
  settleIxs,
  signPcVoucher,
  TOKEN_PROGRAM_ID,
  Transaction,
  withdrawPayerIx,
  type PcChannel,
  type SplitEntry,
} from "@cusp/sdk/payment-channels";

import { flags, jsonSafe, need, sleep } from "../shared/http";
import { admitChannel, DAY_SECS, type AdmissionPolicy } from "./admission";
import { keypairSigner, SpotSettler } from "./settler";

const USDC = 1_000_000n;
const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

// ---------------------------------------------------------------- prepare

/** An SPL mint account (82 bytes) with `authority` as mint authority, no freeze authority, 6 decimals. */
function mintAccountJson(address: PublicKey, authority: PublicKey) {
  const data = Buffer.alloc(82);
  data.writeUInt32LE(1, 0);
  authority.toBuffer().copy(data, 4);
  data.writeBigUInt64LE(0n, 36);
  data.writeUInt8(6, 44);
  data.writeUInt8(1, 45);
  data.writeUInt32LE(0, 46);
  return {
    pubkey: address.toBase58(),
    account: { lamports: 1_461_600, data: [data.toString("base64"), "base64"], owner: TOKEN_PROGRAM_ID.toBase58(), executable: false, rentEpoch: 18446744073709551615n, space: 82 },
  };
}

function prepare(runDir: string): void {
  const authority = loadOrCreateKeypair(join(runDir, "keys", "usdc-mint-authority.json"));
  // rentEpoch u64::MAX (rent-exempt) must stay an integer literal in the JSON, so it is written by hand.
  writeFileSync(join(runDir, "usdc-mint.json"), JSON.stringify(mintAccountJson(MAINNET_USDC_MINT, authority.publicKey), (_k, v) => (typeof v === "bigint" ? `__BIG${v}` : v), 2).replace(/"__BIG(\d+)"/g, "$1"));
  console.log(`wrote ${join(runDir, "usdc-mint.json")}: a local mint at ${MAINNET_USDC_MINT.toBase58()} whose mint authority is ${authority.publicKey.toBase58()}`);
}

// ---------------------------------------------------------------- run

interface Check {
  scenario: string;
  name: string;
  ok: boolean;
  detail?: unknown;
}

const checks: Check[] = [];
function expect(scenario: string, name: string, ok: boolean, detail?: unknown): void {
  checks.push({ scenario, name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  [${scenario}] ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail, jsonSafe)}`}`);
}

async function main(): Promise<void> {
  const [mode] = process.argv.slice(2);
  const f = flags(process.argv.slice(3));
  const runDir = need(f, "run-dir");
  if (mode === "prepare") return prepare(runDir);
  if (mode !== "run") throw new Error("usage: harness.ts prepare|run --run-dir DIR [--rpc URL --so FILE]");

  const rpc = need(f, "rpc");
  const so = need(f, "so");
  const connection = new Connection(rpc, "confirmed");
  const send = (tx: Transaction, signers: Keypair[]) => sendAndConfirmTransaction(connection, tx, signers, { commitment: "confirmed" });

  // ---- 0. the program under test is the mainnet binary
  const soBytes = readFileSync(so);
  const soHash = createHash("sha256").update(soBytes).digest("hex");
  expect("program", "binary sha256 matches the mainnet dump pinned in the SDK", soHash === PAYMENT_CHANNELS_MAINNET_SO_SHA256, { soHash });
  const programAcct = await connection.getAccountInfo(PAYMENT_CHANNELS_PROGRAM_ID);
  let loaded: Buffer = Buffer.alloc(0);
  if (programAcct?.owner.equals(BPF_UPGRADEABLE)) {
    const programData = new PublicKey(programAcct.data.subarray(4, 36));
    const pd = await connection.getAccountInfo(programData);
    loaded = pd ? Buffer.from(pd.data.subarray(45)) : Buffer.alloc(0);
  } else if (programAcct) {
    loaded = Buffer.from(programAcct.data);
  }
  const loadedMatches = loaded.length >= soBytes.length && loaded.subarray(0, soBytes.length).equals(soBytes) && loaded.subarray(soBytes.length).every((b) => b === 0);
  expect("program", "the validator runs exactly that binary at CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX", !!programAcct?.executable && loadedMatches, {
    owner: programAcct?.owner.toBase58(),
    loadedBytes: loaded.length,
  });

  // ---- actors
  const mintAuthority = loadKeypair(join(runDir, "keys", "usdc-mint-authority.json"));
  const operator = Keypair.generate(); // fee payer and rent payer (a Kora stand-in)
  const cuspPayee = Keypair.generate(); // K1 (a): CUSP's payee key; would live in KMS
  const provider = Keypair.generate(); // a provider's own key, for the wrong-payee case
  const buyers = Array.from({ length: 6 }, () => Keypair.generate());
  for (const k of [operator, mintAuthority, ...buyers]) await airdrop(connection, k.publicKey, 10);
  for (const b of buyers) await mintLocalUsdc(connection, mintAuthority, MAINNET_USDC_MINT, b.publicKey, 10n * USDC);
  // distribute needs every ATA it pays to exist: payee, payer and the treasury the mainnet build names.
  for (const owner of [cuspPayee.publicKey, provider.publicKey, PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER]) {
    await mintLocalUsdc(connection, mintAuthority, MAINNET_USDC_MINT, owner, 0n);
  }
  const fakeMint = await createLocalUsdc(connection, mintAuthority);
  await mintLocalUsdc(connection, mintAuthority, fakeMint, buyers[4].publicKey, 10n * USDC);

  const balance = async (owner: PublicKey, mint = MAINNET_USDC_MINT): Promise<bigint> => {
    const b = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner, true)).catch(() => null);
    return b ? BigInt(b.value.amount) : 0n;
  };

  // CUSP's admission policy under K1 (a). The session key each buyer registered is recorded in `registered`.
  const registered = new Map<string, PublicKey>();
  const policy: AdmissionPolicy = {
    acceptablePayees: () => [cuspPayee.publicKey],
    mint: MAINNET_USDC_MINT,
    minGraceSecs: DAY_SECS,
    expectedSigner: (ch) => registered.get(ch.payer.toBase58()) ?? null,
    minDeposit: 1n * USDC,
  };

  let saltCounter = 1n;
  async function open(buyer: Keypair, o: { payee: PublicKey; grace: number; splits?: SplitEntry[]; signer: PublicKey; mint?: PublicKey; deposit?: bigint }) {
    const openSlot = BigInt(await connection.getSlot("confirmed"));
    const { ix, channel } = openIx({
      payer: buyer.publicKey,
      rentPayer: operator.publicKey,
      payee: o.payee,
      mint: o.mint ?? MAINNET_USDC_MINT,
      authorizedSigner: o.signer,
      salt: saltCounter++,
      openSlot,
      deposit: o.deposit ?? 10n * USDC,
      gracePeriod: o.grace,
      splits: o.splits,
    });
    await send(new Transaction().add(ix), [operator, buyer]);
    const info = await connection.getAccountInfo(channel);
    if (!info) throw new Error("channel not created");
    return { channel, state: decodePcChannel(info.data), owner: info.owner };
  }
  const reload = async (channel: PublicKey): Promise<PcChannel | null> => {
    const info = await connection.getAccountInfo(channel);
    return info ? decodePcChannel(info.data) : null;
  };
  async function expectProgramError(scenario: string, name: string, p: Promise<unknown>, code: number) {
    try {
      await p;
      expect(scenario, name, false, { error: "transaction succeeded" });
    } catch (e) {
      const got = pcErrorCode(e);
      expect(scenario, name, got === code, { expected: `${code} ${PC_ERRORS[code] ?? ""}`.trim(), got });
    }
  }

  const settler = new SpotSettler(connection, keypairSigner(cuspPayee), keypairSigner(operator), {
    settleAtUnsettled: 2n * USDC,
    maxUnsettledAgeMs: 6 * 3600 * 1000,
    treasuryOwner: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER,
  });

  // ---- 1. admitted channel; requestClose answered by settleAndSeal
  {
    const S = "1 admitted";
    const buyer = buyers[0];
    const session = Keypair.generate();
    registered.set(buyer.publicKey.toBase58(), session.publicKey);
    const operatorLamports0 = await connection.getBalance(operator.publicKey);
    const { channel, state, owner } = await open(buyer, { payee: cuspPayee.publicKey, grace: DAY_SECS, signer: session.publicKey });
    const adm = admitChannel(state, owner, policy);
    expect(S, "admission passes for payee = CUSP, no splits, 24 h grace, USDC, registered session key", adm.ok, adm);
    settler.track(channel);
    const key = signingKeyOf(session);
    const steps = [500_000n, 1_200_000n, 2_000_000n, 2_750_000n, 3_100_000n];
    for (const c of steps.slice(0, 3)) settler.offerVoucher(signPcVoucher(key, channel, c), state);
    await settler.tick();
    expect(S, "a threshold settle advances the on-chain watermark to the best voucher (2.00 USDC)", (await reload(channel))?.settled === 2_000_000n);
    for (const c of steps.slice(3)) settler.offerVoucher(signPcVoucher(key, channel, c), state);

    const forged = signPcVoucher(signingKeyOf(Keypair.generate()), channel, 9_000_000n);
    expect(S, "the settler refuses a voucher not signed by the channel's signer", !settler.offerVoucher(forged, state));
    await expectProgramError(S, "the program refuses the same forged voucher", send(new Transaction().add(...settleIxs(forged)), [operator]), 237);

    await send(new Transaction().add(requestCloseIx(channel, buyer.publicKey)), [operator, buyer]);
    expect(S, "requestClose moves the channel to CLOSING", (await reload(channel))?.status === PcChannelStatus.Closing);
    await expectProgramError(S, "with a 24 h grace the buyer cannot seal early", send(new Transaction().add(sealIx(channel)), [operator]), 2201);

    const payee0 = await balance(cuspPayee.publicKey);
    const buyer0 = await balance(buyer.publicKey);
    await settler.tick();
    const kinds = settler.events.filter((e) => e.channel === channel.toBase58()).map((e) => e.kind);
    expect(S, "the settler alerts on close, seals with the best voucher, then distributes", (["close_requested", "sealed_with_voucher", "distributed"] as const).every((k) => kinds.includes(k)), kinds);
    const payeeGot = (await balance(cuspPayee.publicKey)) - payee0;
    const buyerGot = (await balance(buyer.publicKey)) - buyer0;
    expect(S, "payee receives every vouchered micro-dollar (3.10 USDC)", payeeGot === 3_100_000n, { payeeGot });
    expect(S, "buyer is refunded the rest of the deposit (6.90 USDC)", buyerGot === 6_900_000n, { buyerGot });
    const after = await connection.getAccountInfo(channel);
    const st = after ? decodePcChannel(after.data).status : null;
    expect(S, "the channel ends DISTRIBUTED (or deallocated) and the escrow is closed", st === null || st === PcChannelStatus.Distributed, { status: st === null ? "deallocated" : PcChannelStatus[st] });
    // The operator fronted both rents at open. The escrow ATA's comes back at distribute; the channel PDA's comes back
    // at reclaim, once 1,500 slots have passed since open_slot. So its net cost now is that PDA rent plus fees.
    const net = (await connection.getBalance(operator.publicKey)) - operatorLamports0;
    const pdaRent = await connection.getMinimumBalanceForRentExemption(256);
    const stillHeld = st === null ? 0 : pdaRent;
    expect(S, "the rent payer is out only the channel PDA rent (until reclaim) plus fees", -net >= stillHeld && -net <= stillHeld + 0.001 * LAMPORTS_PER_SOL, { netLamports: net, pdaRent });
  }

  // ---- 2. self-splits
  {
    const S = "2 self-splits";
    const buyer = buyers[1];
    const session = Keypair.generate();
    registered.set(buyer.publicKey.toBase58(), session.publicKey);
    const splits = [{ recipient: buyer.publicKey, bps: 9_900 }];
    const { channel, state, owner } = await open(buyer, { payee: cuspPayee.publicKey, grace: DAY_SECS, signer: session.publicKey, splits });
    const adm = admitChannel(state, owner, policy);
    expect(S, "admission refuses a channel that commits to splits", !adm.ok && adm.reasons.includes("splits_not_empty"), adm.reasons);
    // What it prevents: CUSP serves 5 USDC, settles it, and distribute pays 99% of it back to the buyer.
    await send(new Transaction().add(...settleIxs(signPcVoucher(signingKeyOf(session), channel, 5n * USDC))), [operator]);
    const payee0 = await balance(cuspPayee.publicKey);
    const buyer0 = await balance(buyer.publicKey);
    await send(new Transaction().add(distributeIx({ channel, state, splits })), [operator]);
    const payeeGot = (await balance(cuspPayee.publicKey)) - payee0;
    const buyerGot = (await balance(buyer.publicKey)) - buyer0;
    expect(S, "the loss it prevents: of 5.00 USDC settled, the payee gets 0.05 and the buyer 4.95", payeeGot === 50_000n && buyerGot === 4_950_000n, { payeeGot, buyerGot });
  }

  // ---- 3. 1 s grace
  {
    const S = "3 one-second grace";
    const buyer = buyers[2];
    const session = Keypair.generate();
    registered.set(buyer.publicKey.toBase58(), session.publicKey);
    const { channel, state, owner } = await open(buyer, { payee: cuspPayee.publicKey, grace: 1, signer: session.publicKey });
    const adm = admitChannel(state, owner, policy);
    expect(S, "admission refuses a 1 s grace", !adm.ok && adm.reasons.includes("grace_too_short"), adm.reasons);
    // What it prevents: CUSP holds an unsettled 4 USDC voucher; the buyer closes, waits out the grace, seals, withdraws.
    settler.track(channel);
    settler.offerVoucher(signPcVoucher(signingKeyOf(session), channel, 4n * USDC), state);
    const buyer0 = await balance(buyer.publicKey);
    await send(new Transaction().add(requestCloseIx(channel, buyer.publicKey)), [operator, buyer]);
    await sleep(2_500);
    await send(new Transaction().add(sealIx(channel)), [operator]);
    await send(new Transaction().add(withdrawPayerIx(channel, buyer.publicKey, MAINNET_USDC_MINT)), [operator, buyer]);
    const buyerGot = (await balance(buyer.publicKey)) - buyer0;
    expect(S, "the loss it prevents: the buyer recovers the full 10.00 USDC deposit", buyerGot === 10n * USDC, { buyerGot });
    await expectProgramError(S, "settleAndSeal with the held voucher now fails", send(new Transaction().add(...settleAndSealIxs(channel, cuspPayee.publicKey, settler.bestVoucher(channel))), [operator, cuspPayee]), 2);
    await settler.tick();
    const lost = settler.events.find((e) => e.channel === channel.toBase58() && e.kind === "lost_vouchers");
    expect(S, "the settler reports the 4.00 USDC it can no longer collect", lost?.detail.lost === "4000000", lost?.detail);
  }

  // ---- 4. wrong payee
  {
    const S = "4 wrong payee";
    const buyer = buyers[3];
    const session = Keypair.generate();
    registered.set(buyer.publicKey.toBase58(), session.publicKey);
    const { state, owner } = await open(buyer, { payee: provider.publicKey, grace: DAY_SECS, signer: session.publicKey });
    const adm = admitChannel(state, owner, policy);
    expect(S, "admission refuses a channel paying someone other than the K1 payee", !adm.ok && adm.reasons.join() === "wrong_payee", adm.reasons);
  }

  // ---- 5. look-alike mint
  {
    const S = "5 look-alike mint";
    const buyer = buyers[4];
    const session = Keypair.generate();
    registered.set(buyer.publicKey.toBase58(), session.publicKey);
    await mintLocalUsdc(connection, mintAuthority, fakeMint, cuspPayee.publicKey, 0n);
    const { state, owner } = await open(buyer, { payee: cuspPayee.publicKey, grace: DAY_SECS, signer: session.publicKey, mint: fakeMint });
    const adm = admitChannel(state, owner, policy);
    expect(S, "admission refuses a 6-decimal mint that is not USDC", !adm.ok && adm.reasons.join() === "wrong_mint", adm.reasons);
  }

  // ---- 6. unregistered voucher signer
  {
    const S = "6 unregistered signer";
    const buyer = buyers[5];
    registered.set(buyer.publicKey.toBase58(), Keypair.generate().publicKey);
    const { state, owner } = await open(buyer, { payee: cuspPayee.publicKey, grace: DAY_SECS, signer: Keypair.generate().publicKey });
    const adm = admitChannel(state, owner, policy);
    expect(S, "admission refuses a channel whose voucher signer is not the session key on file", !adm.ok && adm.reasons.join() === "unexpected_signer", adm.reasons);
  }

  const failed = checks.filter((c) => !c.ok);
  const summary = {
    program: PAYMENT_CHANNELS_PROGRAM_ID.toBase58(),
    soSha256: soHash,
    rpc,
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
    settlerEvents: settler.events,
  };
  writeFileSync(join(runDir, "sf-channels-summary.json"), JSON.stringify(summary, jsonSafe, 2));
  console.log(`\n${summary.passed}/${checks.length} checks passed; summary in ${join(runDir, "sf-channels-summary.json")}`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
