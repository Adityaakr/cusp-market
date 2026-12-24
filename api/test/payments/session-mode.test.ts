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

function setup() {
  const engine = new CuspPaymentEngine({
    backends: memoryBackends({ ledger: { routerKey: { seed: new Uint8Array(32).fill(3) } } }),
    admitSessionChannel: async (c) => ({ address: c, kind: "session", signer: publicKeyOf(sessionKey), depositMicro: "2000000" }),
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

test("session mode: receipt before voucher, the gateway bills at most what was signed", async () => {
  const { engine, request } = setup();
  const WORST = 300_000n;
  let spent = 0n;
  for (let i = 1; i <= 5; i++) {
    // The client signs spent-so-far + this request's headroom, after checking the previous receipt.
    const r = await request(`{"n":${i}}`, spent + WORST);
    assert.ok(r.ok, r.ok ? "" : r.message);
    const h = await engine.hold(r.account, `s${i}`, WORST);
    assert.ok(h.ok, h.ok ? "" : h.reason);
    const c = await engine.capture(h.hold, 100_000n + BigInt(i), receipt(`s${i}`));
    spent += BigInt(c.billedMicro);
  }
  const best = await engine.bestVoucher({ id: channel, session: { channel, voucher: null } });
  assert.ok(best && BigInt(best.cumulative) >= spent, "the gateway holds a voucher covering everything billed");
  // A client that did not raise its voucher after the last receipt has no headroom left for the next request.
  const stale = await request(`{"n":6}`, spent);
  assert.ok(stale.ok);
  const h = await engine.hold(stale.account, "s6", WORST);
  assert.equal(h.ok, false);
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
