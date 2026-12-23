import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { formatUsdc, parseMicro } from "../../src/payments/money";
import { checkChannelVoucher, decodeVoucherHeader, encodeVoucherHeader, signChannelVoucher, voucherPayload } from "../../src/payments/voucher";

test("parseMicro refuses anything but a u64 decimal string", () => {
  assert.equal(parseMicro("18446744073709551615"), (1n << 64n) - 1n);
  for (const bad of ["-1", "1.5", "01", "", "18446744073709551616", 5, null]) assert.throws(() => parseMicro(bad));
  assert.equal(formatUsdc(2_500_001n), "2.500001");
});

// Vectors produced by the SDK's web3.js implementation (sdk/src/payment-channels.ts: pcVoucherPayload, signPcVoucher)
// with secret key bytes all 7 and channel bytes all 9. The Worker code must match them byte for byte.
const SDK_CHANNEL = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
const SDK_PAYLOAD_HEX = "5601090909090909090909090909090909090909090909090909090909090909090915cd5b070000000000b33f7100000000";
const SDK_VOUCHER = {
  channel: SDK_CHANNEL,
  cumulative: "42000",
  expiresAt: "0",
  signer: "GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB",
  signature: "34dc8183a49e832d2c8754f456e599e9ca5a8593db67baf1fe5c82e41c07e4154a5ac46ea5061cfa6713e3617ecba49ce9d62d6a39513188b1b35cd9b6363d02",
};
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

test("vouchers are byte-identical to the SDK's web3.js implementation", () => {
  assert.equal(hex(voucherPayload(SDK_CHANNEL, 123_456_789n, 1_900_000_000n)), SDK_PAYLOAD_HEX);
  assert.deepEqual(signChannelVoucher({ seed: new Uint8Array(32).fill(7) }, SDK_CHANNEL, 42_000n), SDK_VOUCHER);
  assert.ok(checkChannelVoucher(SDK_VOUCHER, { channel: SDK_CHANNEL, signer: SDK_VOUCHER.signer }).ok, "an SDK-signed voucher checks in the Worker");
  assert.equal(voucherPayload(SDK_CHANNEL, (1n << 64n) - 1n, -1n).length, 50);
});

test("voucher checks: channel, signer, deposit, expiry and signature", () => {
  const k = { seed: new Uint8Array(32).fill(3) };
  const signer = publicKeyOf(k);
  const channel = encodeBase58(new Uint8Array(32).fill(4));
  const v = signChannelVoucher(k, channel, 1000n);
  assert.ok(checkChannelVoucher(v, { channel, signer, deposit: 1000n }).ok);
  assert.match((checkChannelVoucher(v, { channel, signer, deposit: 999n }) as { reason: string }).reason, /above the deposit/);
  assert.match((checkChannelVoucher(v, { channel: signer, signer }) as { reason: string }).reason, /not/);
  assert.match((checkChannelVoucher({ ...v, cumulative: "1001" }, { channel, signer }) as { reason: string }).reason, /signature/);
  const exp = signChannelVoucher(k, channel, 5n, 100n);
  assert.match((checkChannelVoucher(exp, { channel, signer, nowSecs: 100 }) as { reason: string }).reason, /expired/);
  assert.ok(checkChannelVoucher(exp, { channel, signer, nowSecs: 99 }).ok);
  assert.deepEqual(decodeVoucherHeader(encodeVoucherHeader(v)), v);
  assert.equal(decodeVoucherHeader("%%%"), null);
});
