/**
 * Localnet proof for the `standard` admission mode (the relaxed side of the K1 switch), run by scripts/sf-front-door.sh
 * against the exact mainnet binary of the Foundation payment-channels program.
 *
 *   tsx src/spot/standard-harness.ts --rpc URL --run-dir DIR --so FILE
 *
 * Policy under test: CUSP_SPOT_ADMISSION=standard with a 600 s settle ceiling and 120 s margin (grace floor 720 s),
 * a 95% payout floor, and one allow-listed split recipient (a facilitator fee account). Scenarios:
 *   A. the x402 `upto` shape (payee = CUSP's zero-share payee seat, 100% split to CUSP's payout, 900 s grace) is
 *      admitted; the buyer's `requestClose` is answered by `settleAndSeal` + `distribute` well inside the grace;
 *   B. the MPP shape with a 1% allow-listed fee split is admitted; a cooperative close pays 99% / 1% exactly;
 *   C-J. every loss case of docs/spot-payment-channels.md stays refused (self-splits, 1 s grace, wrong payee,
 *      look-alike mint, unregistered signer), plus the cases the relaxation opens (a grace just under the floor,
 *      a fee split above the floor, an unverifiable preimage); the loss each refusal prevents is shown on chain.
 * Writes standard-mode-summary.json to the run directory and exits non-zero if any expectation fails.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Connection, Keypair, MAINNET_USDC_MINT, PublicKey } from "@cusp/sdk";
import { airdrop, createLocalUsdc, loadKeypair, mintLocalUsdc, signingKeyOf } from "@cusp/sdk/node";
import {
  decodePcChannel,
  distributeIx,
  getAssociatedTokenAddressSync,
  openIx,
  PAYMENT_CHANNELS_MAINNET_SO_SHA256,
  PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER,
  PAYMENT_CHANNELS_PROGRAM_ID,
  pcErrorCode,
  PcChannelStatus,
  requestCloseIx,
  sealIx,
  sendAndConfirmTransaction,
  settleIxs,
  signPcVoucher,
  Transaction,
  withdrawPayerIx,
  type PcChannel,
  type SplitEntry,
} from "@cusp/sdk/payment-channels";

import { flags, jsonSafe, need, sleep } from "../shared/http";
import { admissionConfigFromEnv, admitChannel, assertSettlerFitsPolicy, DAY_SECS, withAdmissionConfig, type AdmissionPolicy } from "./admission";
import { keypairSigner, SpotSettler } from "./settler";

const USDC = 1_000_000n;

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
  const f = flags();
  const runDir = need(f, "run-dir");
  const rpc = need(f, "rpc");
  const so = need(f, "so");
  const connection = new Connection(rpc, "confirmed");
  const send = (tx: Transaction, signers: Keypair[]) => sendAndConfirmTransaction(connection, tx, signers, { commitment: "confirmed" });

  const soHash = createHash("sha256").update(readFileSync(so)).digest("hex");
  expect("program", "binary sha256 matches the mainnet dump pinned in the SDK", soHash === PAYMENT_CHANNELS_MAINNET_SO_SHA256, { soHash });
  expect("program", "the validator has the program executable at CHNL…", !!(await connection.getAccountInfo(PAYMENT_CHANNELS_PROGRAM_ID))?.executable);

  const mintAuthority = loadKeypair(join(runDir, "keys", "usdc-mint-authority.json"));
  const feePayer = Keypair.generate();
  const cuspPayee = Keypair.generate(); // K1 payee key: MPP payee, x402 zero-share payee seat
  const cuspPayout = Keypair.generate(); // x402 payTo
  const operator = Keypair.generate(); // voucher signer (MPP operator, x402 receiverAuthorizer)
  const facilitatorFee = Keypair.generate(); // the one allow-listed split recipient
  const stranger = Keypair.generate();
  const buyers = Array.from({ length: 10 }, () => Keypair.generate());
  for (const k of [feePayer, mintAuthority, ...buyers]) await airdrop(connection, k.publicKey, 10);
  for (const b of buyers) await mintLocalUsdc(connection, mintAuthority, MAINNET_USDC_MINT, b.publicKey, 10n * USDC);
  for (const owner of [cuspPayee.publicKey, cuspPayout.publicKey, facilitatorFee.publicKey, stranger.publicKey, PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER]) {
    await mintLocalUsdc(connection, mintAuthority, MAINNET_USDC_MINT, owner, 0n);
  }
  const fakeMint = await createLocalUsdc(connection, mintAuthority);
  await mintLocalUsdc(connection, mintAuthority, fakeMint, buyers[6].publicKey, 10n * USDC);
  await mintLocalUsdc(connection, mintAuthority, fakeMint, cuspPayee.publicKey, 0n);

  const balance = async (owner: PublicKey): Promise<bigint> => {
    const b = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(MAINNET_USDC_MINT, owner, true)).catch(() => null);
    return b ? BigInt(b.value.amount) : 0n;
  };

  // ---- the policy, built from config exactly as the gateway builds it
  const cfg = admissionConfigFromEnv({
    CUSP_SPOT_ADMISSION: "standard",
    CUSP_SPOT_SETTLE_CEILING_SECS: "600",
    CUSP_SPOT_GRACE_MARGIN_SECS: "120",
    CUSP_SPOT_MIN_PAYOUT_BPS: "9500",
    CUSP_SPOT_ALLOWED_SPLITS: facilitatorFee.publicKey.toBase58(),
  });
  const base: AdmissionPolicy = { acceptablePayees: () => [cuspPayee.publicKey], mint: MAINNET_USDC_MINT, minGraceSecs: DAY_SECS, expectedSigner: () => operator.publicKey, minDeposit: 1n };
  const policy = withAdmissionConfig(base, cfg, () => [cuspPayout.publicKey, cuspPayee.publicKey]);
  const settlerOpts = { settleAtUnsettled: 5n * USDC, maxUnsettledAgeMs: 300_000, tickMs: 2_000 };
  assertSettlerFitsPolicy(policy, settlerOpts);
  expect("config", "the settler fits the policy: unsettled age + tick ≤ settle ceiling < grace floor", true, { ceiling: cfg.settleCeilingSecs, floor: cfg.settleCeilingSecs + cfg.graceMarginSecs });
  let misfit = false;
  try {
    assertSettlerFitsPolicy(policy, { maxUnsettledAgeMs: 900_000, tickMs: 2_000 });
  } catch {
    misfit = true;
  }
  expect("config", "a settler slower than the ceiling is refused at startup", misfit);

  const settler = new SpotSettler(connection, keypairSigner(cuspPayee), keypairSigner(feePayer), { ...settlerOpts, treasuryOwner: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER });

  let salt = 1n;
  async function open(buyer: Keypair, o: { payee?: PublicKey; grace: number; splits?: SplitEntry[]; signer?: PublicKey; mint?: PublicKey }) {
    const openSlot = BigInt(await connection.getSlot("confirmed"));
    const { ix, channel } = openIx({
      payer: buyer.publicKey,
      rentPayer: feePayer.publicKey,
      payee: o.payee ?? cuspPayee.publicKey,
      mint: o.mint ?? MAINNET_USDC_MINT,
      authorizedSigner: o.signer ?? operator.publicKey,
      salt: salt++,
      openSlot,
      deposit: 10n * USDC,
      gracePeriod: o.grace,
      splits: o.splits,
    });
    await send(new Transaction().add(ix), [feePayer, buyer]);
    const info = await connection.getAccountInfo(channel);
    if (!info) throw new Error("channel not created");
    return { channel, state: decodePcChannel(info.data), owner: info.owner };
  }
  const reload = async (channel: PublicKey): Promise<PcChannel | null> => {
    const info = await connection.getAccountInfo(channel);
    return info ? decodePcChannel(info.data) : null;
  };
  const opKey = signingKeyOf(operator);

  // ---- A. x402 upto shape, buyer-initiated close answered inside the grace
  {
    const S = "A x402 upto shape";
    const buyer = buyers[0];
    const splits = [{ recipient: cuspPayout.publicKey, bps: 10_000 }];
    const { channel, state, owner } = await open(buyer, { grace: 900, splits });
    const adm = admitChannel(state, owner, policy, splits);
    expect(S, "admitted: zero-share payee seat, 100% to CUSP's payout, 900 s grace", adm.ok, adm.reasons);
    settler.track(channel, splits);
    settler.offerVoucher(signPcVoucher(opKey, channel, 2_300_000n), state);
    await send(new Transaction().add(requestCloseIx(channel, buyer.publicKey)), [feePayer, buyer]);
    let early = 0;
    try {
      await send(new Transaction().add(sealIx(channel)), [feePayer]);
    } catch (e) {
      early = pcErrorCode(e) ?? -1;
    }
    expect(S, "during the 900 s grace the buyer cannot seal and walk away", early === 2201, { error: early });
    const payout0 = await balance(cuspPayout.publicKey);
    const buyer0 = await balance(buyer.publicKey);
    const t0 = Date.now();
    await settler.tick();
    const ms = Date.now() - t0;
    const payoutGot = (await balance(cuspPayout.publicKey)) - payout0;
    const buyerGot = (await balance(buyer.publicKey)) - buyer0;
    const kinds = settler.events.filter((e) => e.channel === channel.toBase58()).map((e) => e.kind);
    expect(S, "the settler answers the close with settleAndSeal + distribute on its next tick", kinds.includes("sealed_with_voucher") && kinds.includes("distributed"), { kinds, ms });
    expect(S, "distribute pays the vouchered 2.30 USDC to payTo and refunds the buyer 7.70", payoutGot === 2_300_000n && buyerGot === 7_700_000n, { payoutGot, buyerGot });
    expect(S, "the zero-share payee seat receives nothing", (await balance(cuspPayee.publicKey)) === 0n);
  }

  // ---- B. MPP shape with an allow-listed 1% fee, cooperative close
  {
    const S = "B MPP shape + 1% fee";
    const buyer = buyers[1];
    const splits = [{ recipient: facilitatorFee.publicKey, bps: 100 }];
    const { channel, state, owner } = await open(buyer, { grace: 900, splits });
    const adm = admitChannel(state, owner, policy, splits);
    expect(S, "admitted: payee = CUSP, 1% to the allow-listed fee account, 900 s grace", adm.ok, adm.reasons);
    settler.track(channel, splits);
    settler.offerVoucher(signPcVoucher(opKey, channel, 4_000_000n), state);
    const p0 = await balance(cuspPayee.publicKey);
    const f0 = await balance(facilitatorFee.publicKey);
    const b0 = await balance(buyer.publicKey);
    const { settled } = await settler.closeNow(channel);
    const st = await reload(channel);
    expect(S, "closeNow seals and distributes in one transaction", settled === 4_000_000n && (st === null || st.status === PcChannelStatus.Distributed), { settled, status: st ? PcChannelStatus[st.status] : "deallocated" });
    const got = { payee: (await balance(cuspPayee.publicKey)) - p0, fee: (await balance(facilitatorFee.publicKey)) - f0, buyer: (await balance(buyer.publicKey)) - b0 };
    expect(S, "of 4.00 USDC: payee 3.96, fee 0.04, buyer refunded 6.00", got.payee === 3_960_000n && got.fee === 40_000n && got.buyer === 6_000_000n, got);
  }

  // ---- C. self-splits stay refused (and the loss, on chain)
  {
    const S = "C self-splits";
    const buyer = buyers[2];
    const splits = [{ recipient: buyer.publicKey, bps: 9_900 }];
    const { channel, state, owner } = await open(buyer, { grace: 900, splits });
    const adm = admitChannel(state, owner, policy, splits);
    expect(S, "refused: the buyer is not an allow-listed recipient, and the payout share is 1%", !adm.ok && adm.reasons.includes("split_recipient_not_allowed") && adm.reasons.includes("payee_share_too_low"), adm.reasons);
    await send(new Transaction().add(...settleIxs(signPcVoucher(opKey, channel, 5n * USDC))), [feePayer]);
    const p0 = await balance(cuspPayee.publicKey);
    const b0 = await balance(buyer.publicKey);
    await send(new Transaction().add(distributeIx({ channel, state, splits })), [feePayer]);
    const got = { payee: (await balance(cuspPayee.publicKey)) - p0, buyer: (await balance(buyer.publicKey)) - b0 };
    expect(S, "the loss it prevents: of 5.00 USDC settled, the payee gets 0.05 and the buyer 4.95", got.payee === 50_000n && got.buyer === 4_950_000n, got);
  }

  // ---- D. 1 s grace stays refused (and the loss, on chain)
  {
    const S = "D one-second grace";
    const buyer = buyers[3];
    const splits = [{ recipient: cuspPayout.publicKey, bps: 10_000 }];
    const { channel, state, owner } = await open(buyer, { grace: 1, splits });
    const adm = admitChannel(state, owner, policy, splits);
    expect(S, "refused: grace below settle ceiling + margin (720 s)", !adm.ok && adm.reasons.join() === "grace_too_short", adm.reasons);
    settler.track(channel, splits);
    settler.offerVoucher(signPcVoucher(opKey, channel, 4n * USDC), state);
    const b0 = await balance(buyer.publicKey);
    await send(new Transaction().add(requestCloseIx(channel, buyer.publicKey)), [feePayer, buyer]);
    await sleep(2_500);
    await send(new Transaction().add(sealIx(channel)), [feePayer]);
    await send(new Transaction().add(withdrawPayerIx(channel, buyer.publicKey, MAINNET_USDC_MINT)), [feePayer, buyer]);
    const got = (await balance(buyer.publicKey)) - b0;
    expect(S, "the loss it prevents: the buyer recovers the full 10.00 USDC over a 4.00 USDC voucher", got === 10n * USDC, { buyerGot: got });
    await settler.tick();
    const lost = settler.events.find((e) => e.channel === channel.toBase58() && e.kind === "lost_vouchers");
    expect(S, "the settler reports the 4.00 USDC it can no longer collect", lost?.detail.lost === "4000000", lost?.detail);
  }

  // ---- E. a grace just under the floor
  {
    const S = "E 719 s grace";
    const splits = [{ recipient: cuspPayout.publicKey, bps: 10_000 }];
    const { state, owner } = await open(buyers[4], { grace: 719, splits });
    const adm = admitChannel(state, owner, policy, splits);
    expect(S, "refused: 719 s < 600 s ceiling + 120 s margin", !adm.ok && adm.reasons.join() === "grace_too_short", adm.reasons);
  }

  // ---- F. wrong payee
  {
    const S = "F wrong payee";
    const { state, owner } = await open(buyers[5], { payee: stranger.publicKey, grace: 900 });
    const adm = admitChannel(state, owner, policy, []);
    expect(S, "refused: payee is not CUSP's K1 payee (and its remainder is not CUSP's payout)", !adm.ok && adm.reasons.includes("wrong_payee") && adm.reasons.includes("payee_share_too_low"), adm.reasons);
  }

  // ---- G. look-alike mint
  {
    const S = "G look-alike mint";
    const { state, owner } = await open(buyers[6], { grace: 900, mint: fakeMint });
    const adm = admitChannel(state, owner, policy, []);
    expect(S, "refused: a 6-decimal mint that is not USDC", !adm.ok && adm.reasons.join() === "wrong_mint", adm.reasons);
  }

  // ---- H. unregistered voucher signer
  {
    const S = "H unregistered signer";
    const { state, owner } = await open(buyers[7], { grace: 900, signer: Keypair.generate().publicKey });
    const adm = admitChannel(state, owner, policy, []);
    expect(S, "refused: the voucher signer is not CUSP's operator", !adm.ok && adm.reasons.join() === "unexpected_signer", adm.reasons);
  }

  // ---- I. allow-listed recipient, but over the floor
  {
    const S = "I fee above the floor";
    const splits = [{ recipient: facilitatorFee.publicKey, bps: 600 }];
    const { state, owner } = await open(buyers[8], { grace: 900, splits });
    const adm = admitChannel(state, owner, policy, splits);
    expect(S, "refused: 6% to the fee account leaves CUSP 94% < 95%", !adm.ok && adm.reasons.join() === "payee_share_too_low", adm.reasons);
  }

  // ---- J. a preimage that does not match the on-chain hash
  {
    const S = "J unverified preimage";
    const real = [{ recipient: stranger.publicKey, bps: 5_000 }];
    const { state, owner } = await open(buyers[9], { grace: 900, splits: real });
    const claimed = [{ recipient: facilitatorFee.publicKey, bps: 100 }];
    const a1 = admitChannel(state, owner, policy, claimed);
    const a2 = admitChannel(state, owner, policy);
    expect(S, "refused: a claimed preimage that does not hash to the channel's distribution hash", !a1.ok && a1.reasons.includes("splits_unverified"), a1.reasons);
    expect(S, "refused: splits with no preimage at all", !a2.ok && a2.reasons.includes("splits_unverified"), a2.reasons);
  }

  const failed = checks.filter((c) => !c.ok);
  const summary = { program: PAYMENT_CHANNELS_PROGRAM_ID.toBase58(), soSha256: soHash, rpc, mode: cfg, passed: checks.length - failed.length, failed: failed.length, checks, settlerEvents: settler.events };
  writeFileSync(join(runDir, "standard-mode-summary.json"), JSON.stringify(summary, jsonSafe, 2));
  console.log(`\n${summary.passed}/${checks.length} checks passed; summary in ${join(runDir, "standard-mode-summary.json")}`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
