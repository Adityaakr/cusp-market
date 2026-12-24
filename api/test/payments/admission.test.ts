import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";

import { admitChannel, leg1Splits, type AdmissionPolicy } from "../../src/payments/admission";
import { channelAddress, PAYMENT_CHANNELS_PROGRAM, splitsHash, type PcChannel, type SplitEntry } from "../../src/payments/channels";

const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const LIFECYCLE = k(2), VAULT = k(4), MINT = k(3), OPERATOR = k(5), BUYER = k(1);
const policy: AdmissionPolicy = { payee: LIFECYCLE, vault: VAULT, mint: MINT, minGraceSecs: 3600, expectedSigner: OPERATOR, maxDeposit: 5_000_000n };

function channel(over: Partial<PcChannel> = {}, splits: SplitEntry[] = leg1Splits(VAULT)): { ch: PcChannel; address: string; splits: SplitEntry[] } {
  const ch: PcChannel = {
    status: "open", salt: 1n, deposit: 2_000_000n, settled: 0n, payoutWatermark: 0n, closureStartedAt: 0n, payerWithdrawnAt: 0n,
    gracePeriod: 3600, distributionHash: splitsHash(splits), payer: BUYER, payee: LIFECYCLE, authorizedSigner: OPERATOR, mint: MINT, rentPayer: BUYER, openSlot: 100n,
    ...over,
  };
  return { ch, address: channelAddress(ch)[0], splits };
}
const admit = (c: ReturnType<typeof channel>, owner = PAYMENT_CHANNELS_PROGRAM) => admitChannel(c.ch, { owner, address: c.address, splits: c.splits }, policy);

test("the hub's leg-1 shape is admitted", () => {
  assert.deepEqual(admit(channel()).reasons, []);
});

test("every way to take the money back is refused", () => {
  const cases: [string, ReturnType<typeof channel>, string][] = [
    ["grace_too_short", channel({ gracePeriod: 1 }), "1 s grace: request_close, seal, withdraw_payer"],
    ["wrong_payee", channel({ payee: BUYER }), "payee is the buyer"],
    ["split_recipient_not_allowed", channel({}, [{ recipient: BUYER, bps: 10_000 }]), "splits route the payout back"],
    ["payout_share_too_low", channel({}, [{ recipient: VAULT, bps: 5_000 }, { recipient: BUYER, bps: 5_000 }]), "half the payout back"],
    ["wrong_mint", channel({ mint: k(9) }), "look-alike mint"],
    ["unexpected_signer", channel({ authorizedSigner: BUYER }), "buyer signs operator vouchers"],
    ["deposit_over_cap", channel({ deposit: 6_000_000n }), "deposit over the operator cap"],
    ["not_open", channel({ status: "closing" }), "already closing"],
  ];
  for (const [reason, c, why] of cases) assert.ok(admit(c).reasons.includes(reason as never), `${why}: ${admit(c).reasons}`);
});

test("splits must be proven, the owner must be the program, the address must be the PDA", () => {
  const c = channel();
  assert.ok(admitChannel(c.ch, { owner: PAYMENT_CHANNELS_PROGRAM, address: c.address }, policy).reasons.includes("splits_unverified"));
  assert.ok(admitChannel(c.ch, { owner: PAYMENT_CHANNELS_PROGRAM, address: c.address, splits: [{ recipient: VAULT, bps: 9_999 }] }, policy).reasons.includes("splits_unverified"));
  assert.ok(admit(c, k(8)).reasons.includes("wrong_program"));
  assert.ok(admitChannel(c.ch, { owner: PAYMENT_CHANNELS_PROGRAM, address: k(7), splits: c.splits }, policy).reasons.includes("wrong_address"));
});

test("no splits pays the payee: admitted when the payee is CUSP's", () => {
  assert.deepEqual(admit(channel({}, [])).reasons, []);
});
