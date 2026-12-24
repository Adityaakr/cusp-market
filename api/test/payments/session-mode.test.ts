import assert from "node:assert/strict";
import { test } from "node:test";

import { publicKeyOf, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { signRequest } from "../../src/payments/request-auth";
import { sessionRequest } from "../../src/payments/session-mode";
import { encodeVoucherHeader, signChannelVoucher } from "../../src/payments/voucher";

const sessionKey = { seed: new Uint8Array(32).fill(21) };
const other = { seed: new Uint8Array(32).fill(22) };
const channel = publicKeyOf({ seed: new Uint8Array(32).fill(23) });
const path = "/v1/chat/completions";
const receipt = (requestId: string) => ({ receipt: { requestId }, signature: "" }) as unknown as SignedReceiptV1;

function setup(creditMicro = "300000") {
  const engine = new CuspPaymentEngine({
    backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(3) } } }),
    admitSessionChannel: async (c) => ({ address: c, kind: "session", signer: publicKeyOf(sessionKey), depositMicro: "2000000", creditMicro }),
  });
  const request = (body: string, cumulative: bigint, opts: { key?: { seed: Uint8Array }; voucherKey?: { seed: Uint8Array }; nonce?: string; signedBody?: string; voucherChannel?: string } = {}) => {
    const v = signChannelVoucher(opts.voucherKey ?? sessionKey, opts.voucherChannel ?? channel, cumulative);
    const h = new Headers({
      "x-cusp-channel": channel,
      "x-cusp-voucher": encodeVoucherHeader(v),
      "x-cusp-auth": signRequest(opts.key ?? sessionKey, { method: "POST", path, owner: channel, channel, body: opts.signedBody ?? body }, undefined, opts.nonce),
    });
    return sessionRequest(h, "POST", path, body, engine);
  };
  return { engine, request };
}

test("session mode: receipt before voucher, the settler can claim exactly what was billed", async () => {
  const { engine, request } = setup();
  const WORST = 300_000n;
  let spent = 0n;
  for (let i = 1; i <= 5; i++) {
    // Request i carries a voucher for exactly what was billed through request i-1 (signed after checking its receipt).
    const r = await request(`{"n":${i}}`, spent);
    assert.ok(r.ok, r.ok ? "" : r.message);
    const h = await engine.hold(r.account, `s${i}`, WORST);
    assert.ok(h.ok, h.ok ? "" : h.reason);
    const c = await engine.capture(h.hold, 100_000n + BigInt(i), receipt(`s${i}`));
    spent += BigInt(c.billedMicro);
    const claim = await engine.bestVoucher({ id: channel, session: { channel, voucher: null } });
    assert.ok(!claim || BigInt(claim.cumulative) <= spent, "never claimable above what was billed");
  }
  // A client that stops paying gets no second request on credit.
  const unpaid = await request(`{"n":6}`, spent - 100_005n);
  assert.equal(unpaid.ok, true);
  const h = await engine.hold(unpaid.account, "s6", WORST);
  assert.equal(h.ok || h.code, "invalid_voucher", "a voucher below what was billed is refused");
  const close = await request(`{"n":7}`, spent);
  assert.ok(close.ok);
  await engine.hold(close.account, "s7", 1n).then((x) => assert.ok(x.ok));
  const claim = await engine.bestVoucher({ id: channel, session: { channel, voucher: null } });
  assert.equal(claim?.cumulative, spent.toString(), "the exact voucher is claimable");
});

test("prepaid headroom is never claimable until it has been billed", async () => {
  const { engine, request } = setup("0");
  const r = await request("{}", 900_000n); // prepay 0.9 for a 0.3 worst case
  assert.ok(r.ok);
  const h = await engine.hold(r.account, "p1", 300_000n);
  assert.ok(h.ok);
  await engine.capture(h.hold, 120_000n, receipt("p1"));
  assert.equal(await engine.bestVoucher({ id: channel, session: { channel, voucher: null } }), null, "0.9 voucher, 0.12 billed: nothing claimable");
  const flat = await engine.hold({ ...r.account, session: { ...r.account.session!, flat: true } }, "p2", 780_000n);
  assert.ok(flat.ok);
  const c = await engine.capture(flat.hold, 1n, receipt("p2"));
  assert.equal(c.billedMicro, "780000", "a fixed-price hold bills its whole amount when served");
  assert.equal((await engine.bestVoucher({ id: channel, session: { channel, voucher: null } }))?.cumulative, "900000");
});

test("session mode refuses: no voucher, voucher for another channel, other signer, tampered body, replayed nonce", async () => {
  const { request } = setup();
  const noVoucher = await sessionRequest(new Headers({ "x-cusp-channel": channel }), "POST", path, "{}", setup().engine);
  assert.equal(noVoucher.ok || noVoucher.code, "voucher_required");
  const wrongChannel = await request("{}", 1n, { voucherChannel: publicKeyOf(other) });
  assert.equal(wrongChannel.ok || wrongChannel.code, "invalid_voucher");
  const otherSigner = await request("{}", 1n, { key: other });
  assert.equal(otherSigner.ok || otherSigner.code, "unauthorized", "auth by a key other than the voucher's");
  const tampered = await request('{"a":2}', 1n, { signedBody: '{"a":1}' });
  assert.equal(tampered.ok || tampered.code, "unauthorized");
  const nonce = "0123456789abcdef0123456789abcdef";
  assert.equal((await request("{}", 1n, { nonce })).ok, true);
  const again = await request("{}", 1n, { nonce });
  assert.equal(again.ok || again.code, "replayed");
});

test("session mode: a voucher from a key other than the channel's signer is refused at the hold", async () => {
  const { engine, request } = setup();
  const r = await request("{}", 500_000n, { key: other, voucherKey: other });
  assert.ok(r.ok, "the request itself is consistently signed");
  const h = await engine.hold(r.account, "x", 100_000n);
  assert.equal(h.ok || h.code, "invalid_voucher");
});
