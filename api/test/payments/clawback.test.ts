import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";

import { ProviderLedgerCore } from "../../src/payments/provider-ledger";
import { MemoryStorage } from "../../src/payments/storage";

const P = encodeBase58(new Uint8Array(32).fill(9));
const CH = encodeBase58(new Uint8Array(32).fill(7));

async function ledger() {
  const led = new ProviderLedgerCore(new MemoryStorage(), { routerKey: { seed: new Uint8Array(32).fill(5) } });
  await led.ensure(P);
  return led;
}

test("clawback: a recount takes back what no voucher covers yet, at most what the request was credited", async () => {
  const led = await ledger();
  await led.credit("r1", "300");
  await led.credit("r2", "200");
  // No channel yet: nothing is vouchered, so the whole clawback comes off what is owed.
  assert.deepEqual(await led.clawback("r1", "120", "usage_over_report"), { clawedMicro: "120", fromOwedMicro: "120", debtMicro: "0", replay: false });
  assert.equal((await led.snapshot()).owedMicro, "380");
  // Never more than the request was credited, and idempotent by request.
  assert.equal((await led.clawback("r2", "999", "x")).clawedMicro, "200");
  assert.equal((await led.clawback("r2", "999", "x")).replay, true);
  assert.equal((await led.snapshot()).owedMicro, "180");
  // A request that was never credited gives nothing back (it is withheld instead).
  assert.equal((await led.clawback("never", "50", "x")).clawedMicro, "0");
  const snap = await led.snapshot();
  assert.equal(snap.clawedBackMicro, "320");
  assert.equal(snap.debtMicro, "0");
});

test("clawback: a vouchered amount is never undone; the rest becomes a debt the next credits pay first", async () => {
  const led = await ledger();
  assert.equal((await led.attachChannel({ address: CH, depositMicro: "1000" })).ok, true);
  await led.credit("r1", "400"); // vouchered at once: the channel has headroom
  const before = await led.snapshot();
  assert.equal(before.unvoucheredMicro, "0");
  const signed = before.channel!.signedMicro;
  assert.deepEqual(await led.clawback("r1", "150", "usage_over_report"), { clawedMicro: "150", fromOwedMicro: "0", debtMicro: "150", replay: false });
  const after = await led.snapshot();
  assert.equal(after.owedMicro, "400", "the signed voucher stands");
  assert.equal(after.channel!.signedMicro, signed);
  assert.equal(after.debtMicro, "150");
  // The next 100 of credit pays debt; the following 100 pays 50 debt and 50 to the provider.
  await led.credit("r2", "100");
  assert.equal((await led.snapshot()).owedMicro, "400");
  assert.equal((await led.snapshot()).debtMicro, "50");
  const v = await led.credit("r3", "100");
  const s = await led.snapshot();
  assert.equal(s.owedMicro, "450");
  assert.equal(s.debtMicro, "0");
  assert.equal(v.voucher?.cumulative, "450", "the next voucher pays the provider what it is owed after the debt");
});
