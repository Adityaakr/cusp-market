import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Connection, Keypair, MAINNET_USDC_MINT, PublicKey } from "@cusp/sdk";
import { signingKeyOf } from "@cusp/sdk/node";
import { decodePcChannel, EMPTY_SPLITS_HASH, PAYMENT_CHANNELS_PROGRAM_ID, PcChannelStatus, signPcVoucher, splitsHash, type PcChannel } from "@cusp/sdk/payment-channels";

import { admitChannel, DAY_SECS, spendable, type AdmissionPolicy } from "../src/spot/admission";
import { keypairSigner, SpotSettler } from "../src/spot/settler";

const payee = Keypair.generate().publicKey;
const session = Keypair.generate();

function channel(over: Partial<PcChannel> = {}): PcChannel {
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
    gracePeriod: DAY_SECS,
    distributionHash: EMPTY_SPLITS_HASH,
    payer: Keypair.generate().publicKey,
    payee,
    authorizedSigner: session.publicKey,
    mint: MAINNET_USDC_MINT,
    rentPayer: Keypair.generate().publicKey,
    openSlot: 1n,
    ...over,
  };
}

const policy: AdmissionPolicy = {
  acceptablePayees: () => [payee],
  mint: MAINNET_USDC_MINT,
  minGraceSecs: DAY_SECS,
  expectedSigner: () => session.publicKey,
  minDeposit: 1_000_000n,
};

test("admits a channel that pays CUSP's payee in USDC with no splits and a 24 h grace", () => {
  const a = admitChannel(channel(), PAYMENT_CHANNELS_PROGRAM_ID, policy);
  assert.deepEqual(a, { ok: true, reasons: [], detail: [] });
});

test("refuses each way a buyer could game a channel, and reports every reason at once", () => {
  const cases: [Partial<PcChannel>, string][] = [
    [{ distributionHash: splitsHash([{ recipient: Keypair.generate().publicKey, bps: 9_900 }]) }, "splits_not_empty"],
    [{ gracePeriod: 1 }, "grace_too_short"],
    [{ gracePeriod: DAY_SECS - 1 }, "grace_too_short"],
    [{ payee: Keypair.generate().publicKey }, "wrong_payee"],
    [{ mint: Keypair.generate().publicKey }, "wrong_mint"],
    [{ authorizedSigner: Keypair.generate().publicKey }, "unexpected_signer"],
    [{ status: PcChannelStatus.Closing }, "not_open"],
    [{ deposit: 999_999n }, "deposit_too_small"],
  ];
  for (const [over, reason] of cases) {
    const a = admitChannel(channel(over), PAYMENT_CHANNELS_PROGRAM_ID, policy);
    assert.equal(a.ok, false, reason);
    assert.deepEqual(a.reasons, [reason]);
    assert.equal(a.detail.length, 1);
  }
  const owner = admitChannel(channel(), Keypair.generate().publicKey, policy);
  assert.deepEqual(owner.reasons, ["wrong_program"]);
  const many = admitChannel(channel({ gracePeriod: 1, payee: Keypair.generate().publicKey, distributionHash: new Uint8Array(32) }), PAYMENT_CHANNELS_PROGRAM_ID, policy);
  assert.deepEqual(many.reasons.sort(), ["grace_too_short", "splits_not_empty", "wrong_payee"]);
});

test("the K1 seam: the acceptable payee comes from policy, so a per-provider payee is one function away", () => {
  const providerPayee = Keypair.generate().publicKey;
  const perProvider: AdmissionPolicy = { ...policy, acceptablePayees: () => [providerPayee] };
  assert.equal(admitChannel(channel({ payee: providerPayee }), PAYMENT_CHANNELS_PROGRAM_ID, perProvider).ok, true);
  assert.deepEqual(admitChannel(channel(), PAYMENT_CHANNELS_PROGRAM_ID, perProvider).reasons, ["wrong_payee"]);
});

test("real mainnet channels would all be refused by CUSP's policy (none pays CUSP)", () => {
  const fx = JSON.parse(readFileSync(new URL("../../sdk/test/fixtures/mainnet-payment-channels.json", import.meta.url), "utf8")) as {
    accounts: Record<string, { owner: string; data_base64: string }>;
  };
  for (const a of Object.values(fx.accounts)) {
    const r = admitChannel(decodePcChannel(Buffer.from(a.data_base64, "base64")), new PublicKey(a.owner), { ...policy, expectedSigner: undefined, minDeposit: undefined });
    assert.equal(r.ok, false);
    assert.ok(r.reasons.includes("wrong_payee"));
    assert.ok(!r.reasons.includes("wrong_program"));
  }
});

test("spendable is settled plus the credit line, never more than the deposit", () => {
  assert.equal(spendable({ settled: 0n, deposit: 10_000_000n }, 2_000_000n), 2_000_000n);
  assert.equal(spendable({ settled: 9_000_000n, deposit: 10_000_000n }, 2_000_000n), 10_000_000n);
});

test("the settler keeps only valid, increasing vouchers from the channel's signer", () => {
  const settler = new SpotSettler(new Connection("http://127.0.0.1:1"), keypairSigner(Keypair.generate()), keypairSigner(Keypair.generate()), {
    settleAtUnsettled: 1n,
    maxUnsettledAgeMs: 1,
    treasuryOwner: Keypair.generate().publicKey,
    now: () => 1_000_000_000_000,
  });
  const ch = Keypair.generate().publicKey;
  const state = { authorizedSigner: session.publicKey, deposit: 5_000_000n };
  const key = signingKeyOf(session);
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 100n), state), false, "untracked channel");
  settler.track(ch);
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 100n), state), true);
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 100n), state), false, "not above best");
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 50n), state), false, "lower");
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 6_000_000n), state), false, "over deposit");
  assert.equal(settler.offerVoucher(signPcVoucher(signingKeyOf(Keypair.generate()), ch, 200n), state), false, "wrong signer");
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 300n, 999_999_999n), state), false, "expired (expires_at is in seconds)");
  assert.equal(settler.offerVoucher(signPcVoucher(key, ch, 300n, 2_000_000_000n), state), true);
  assert.equal(settler.bestVoucher(ch)?.cumulative, "300");
  const reasons = settler.events.filter((e) => e.kind === "voucher_rejected").map((e) => e.detail.why);
  assert.deepEqual(reasons, ["channel not admitted", "not above the best voucher held", "not above the best voucher held", "over deposit", "signer is not the channel's authorized signer", "expired"]);
});
