import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, MAINNET_USDC_MINT, PublicKey } from "@cusp/sdk";
import { EMPTY_SPLITS_HASH, PAYMENT_CHANNELS_PROGRAM_ID, PcChannelStatus, splitsHash, type PcChannel, type SplitEntry } from "@cusp/sdk/payment-channels";

import { admissionConfigFromEnv, admitChannel, assertSettlerFitsPolicy, DAY_SECS, withAdmissionConfig, type AdmissionPolicy } from "../src/spot/admission";

const cuspPayee = Keypair.generate().publicKey; // K1 payee and payout
const operator = Keypair.generate().publicKey; // fee payer / zero-share lifecycle payee in x402 upto
const facilitatorFee = Keypair.generate().publicKey;
const buyer = Keypair.generate().publicKey;
const signer = Keypair.generate().publicKey;

function channel(over: Partial<PcChannel> = {}, splits?: SplitEntry[]): PcChannel {
  return {
    discriminator: 1,
    version: 1,
    bump: 255,
    status: PcChannelStatus.Open,
    salt: 1n,
    deposit: 10_000_000n,
    settled: 0n,
    payoutWatermark: 0n,
    closureStartedAt: 0n,
    payerWithdrawnAt: 0n,
    gracePeriod: 900,
    distributionHash: splits ? splitsHash(splits) : EMPTY_SPLITS_HASH,
    payer: buyer,
    payee: cuspPayee,
    authorizedSigner: signer,
    mint: MAINNET_USDC_MINT,
    rentPayer: operator,
    openSlot: 1n,
    ...over,
  };
}

const base: AdmissionPolicy = {
  acceptablePayees: () => [cuspPayee, operator],
  mint: MAINNET_USDC_MINT,
  minGraceSecs: DAY_SECS,
  expectedSigner: () => signer,
};
const strict = withAdmissionConfig(base, admissionConfigFromEnv({}));
const standard = withAdmissionConfig(
  base,
  admissionConfigFromEnv({ CUSP_SPOT_ADMISSION: "standard", CUSP_SPOT_ALLOWED_SPLITS: facilitatorFee.toBase58() }),
  () => [cuspPayee],
);
const admit = (p: AdmissionPolicy, ch: PcChannel, splits?: SplitEntry[]) => admitChannel(ch, PAYMENT_CHANNELS_PROGRAM_ID, p, splits);

const x402Splits: SplitEntry[] = [{ recipient: cuspPayee, bps: 10_000 }];
const mppFeeSplits: SplitEntry[] = [{ recipient: facilitatorFee, bps: 100 }];

test("the K1 switch reads from configuration, defaults to strict, and rejects anything else", () => {
  assert.equal(admissionConfigFromEnv({}).mode, "strict");
  const c = admissionConfigFromEnv({ CUSP_SPOT_ADMISSION: "standard" });
  assert.deepEqual([c.mode, c.settleCeilingSecs, c.graceMarginSecs, c.minPayoutShareBps], ["standard", 600, 120, 9_500]);
  assert.throws(() => admissionConfigFromEnv({ CUSP_SPOT_ADMISSION: "lax" }), /K1/);
  assert.throws(() => admissionConfigFromEnv({ CUSP_SPOT_MIN_PAYOUT_BPS: "10001" }), /at most 10000/);
});

test("strict mode refuses both standard shapes: a 15-minute grace and any splits", () => {
  assert.deepEqual(admit(strict, channel({ payee: operator }, x402Splits), x402Splits).reasons.sort(), ["grace_too_short", "splits_not_empty"]);
  assert.deepEqual(admit(strict, channel({}, mppFeeSplits), mppFeeSplits).reasons.sort(), ["grace_too_short", "splits_not_empty"]);
  assert.equal(admit(strict, channel({ gracePeriod: DAY_SECS })).ok, true);
});

test("standard mode admits the x402 upto shape (zero-share operator payee, 100% split to CUSP's payTo)", () => {
  const a = admit(standard, channel({ payee: operator }, x402Splits), x402Splits);
  assert.deepEqual(a, { ok: true, reasons: [], detail: [] });
});

test("standard mode admits the MPP session shape (CUSP payee, a 1% allow-listed facilitator fee, 15 min grace)", () => {
  assert.equal(admit(standard, channel({}, mppFeeSplits), mppFeeSplits).ok, true);
  assert.equal(admit(standard, channel()).ok, true, "no splits at all is fine too");
});

test("standard mode keeps every loss case of docs/spot-payment-channels.md refused", () => {
  const selfSplits = [{ recipient: buyer, bps: 9_900 }];
  const cases: [string, PcChannel, SplitEntry[] | undefined, string[]][] = [
    ["self-splits", channel({}, selfSplits), selfSplits, ["payee_share_too_low", "split_recipient_not_allowed"]],
    ["1 s grace", channel({ gracePeriod: 1 }), undefined, ["grace_too_short"]],
    ["grace one second under ceiling + margin", channel({ gracePeriod: 719 }), undefined, ["grace_too_short"]],
    ["wrong payee", channel({ payee: Keypair.generate().publicKey }), undefined, ["payee_share_too_low", "split_recipient_not_allowed", "wrong_payee"]],
    ["look-alike mint", channel({ mint: Keypair.generate().publicKey }), undefined, ["wrong_mint"]],
    ["unregistered signer", channel({ authorizedSigner: Keypair.generate().publicKey }), undefined, ["unexpected_signer"]],
    ["not open", channel({ status: PcChannelStatus.Closing }), undefined, ["not_open"]],
  ];
  for (const [name, ch, splits, reasons] of cases) {
    const a = admit(standard, ch, splits);
    assert.equal(a.ok, false, name);
    assert.deepEqual(a.reasons.sort(), reasons, name);
  }
  assert.deepEqual(admitChannel(channel(), Keypair.generate().publicKey, standard).reasons, ["wrong_program"]);
});

test("standard mode: allow-listed recipients still cannot take CUSP's share below the floor", () => {
  const greedyFee = [{ recipient: facilitatorFee, bps: 600 }]; // 94% left for CUSP, floor is 95%
  assert.deepEqual(admit(standard, channel({}, greedyFee), greedyFee).reasons, ["payee_share_too_low"]);
  const atFloor = [{ recipient: facilitatorFee, bps: 500 }];
  assert.equal(admit(standard, channel({}, atFloor), atFloor).ok, true);
});

test("standard mode refuses splits it cannot see or that do not match the committed hash", () => {
  assert.deepEqual(admit(standard, channel({}, mppFeeSplits)).reasons, ["splits_unverified"]);
  const lie = [{ recipient: facilitatorFee, bps: 1 }];
  assert.deepEqual(admit(standard, channel({}, mppFeeSplits), lie).reasons, ["splits_unverified"]);
  // An x402-shaped channel whose 100% goes to someone else: the operator payee keeps nothing, CUSP gets nothing.
  const elsewhere = [{ recipient: buyer, bps: 10_000 }];
  assert.deepEqual(admit(standard, channel({ payee: operator }, elsewhere), elsewhere).reasons.sort(), ["payee_share_too_low", "split_recipient_not_allowed"]);
  // Partial payTo split with the operator payee keeping the remainder: the operator is not a payout recipient.
  const partial = [{ recipient: cuspPayee, bps: 9_000 }];
  assert.deepEqual(admit(standard, channel({ payee: operator }, partial), partial).reasons.sort(), ["payee_share_too_low", "split_recipient_not_allowed"]);
});

test("a settler slower than the admission ceiling refuses to start in standard mode", () => {
  assert.doesNotThrow(() => assertSettlerFitsPolicy(standard, { maxUnsettledAgeMs: 600_000, tickMs: 5_000 }));
  assert.throws(() => assertSettlerFitsPolicy(standard, { maxUnsettledAgeMs: 600_001, tickMs: 5_000 }), /ceiling/);
  assert.throws(() => assertSettlerFitsPolicy(standard, { maxUnsettledAgeMs: 1, tickMs: 601_000 }), /tick/);
  assert.doesNotThrow(() => assertSettlerFitsPolicy(strict, { maxUnsettledAgeMs: 6 * 3600_000, tickMs: 5_000 }));
});

test("PublicKey sanity for allow-list parsing", () => {
  const c = admissionConfigFromEnv({ CUSP_SPOT_ADMISSION: "standard", CUSP_SPOT_ALLOWED_SPLITS: ` ${facilitatorFee.toBase58()} , ${operator.toBase58()}` });
  assert.deepEqual(c.allowedSplitRecipients.map((k: PublicKey) => k.toBase58()), [facilitatorFee.toBase58(), operator.toBase58()]);
});
