import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { CuspPaymentEngine, memoryBackends } from "../../src/payments/engine";
import { handleNodeVouchers, type NodeVouchersBody, type NodeVouchersDeps } from "../../src/payments/node-vouchers";
import { signRequest, verifyRequestAuth } from "../../src/payments/request-auth";

/** Headers made by sdk/src/request-auth.ts signRequest (web3.js) for seed all-7 at fixed times and nonces. */
const sdk = JSON.parse(readFileSync(new URL("./fixtures/request-auth-sdk.json", import.meta.url), "utf8")) as Record<"get" | "post", { req: { method: string; path: string; owner: string; channel: string | null; body: string }; header: string }>;
const seven = { seed: new Uint8Array(32).fill(7) };

test("x-cusp-auth is wire-compatible with the SDK", () => {
  assert.equal(signRequest(seven, sdk.get.req, 1_800_000_000, "00112233445566778899aabbccddeeff"), sdk.get.header);
  assert.equal(signRequest(seven, sdk.post.req, 1_800_000_001, "ffeeddccbbaa99887766554433221100"), sdk.post.header);
  const ok = verifyRequestAuth(sdk.post.header, sdk.post.req, 1_800_000_010);
  assert.ok(ok.ok && ok.signer === publicKeyOf(seven));
  assert.equal(verifyRequestAuth(sdk.post.header, { ...sdk.post.req, body: "{}" }, 1_800_000_010).ok, false, "body is covered");
  assert.equal(verifyRequestAuth(sdk.post.header, { ...sdk.post.req, channel: null }, 1_800_000_010).ok, false, "channel pin is covered");
  assert.equal(verifyRequestAuth(sdk.post.header, sdk.post.req, 1_800_000_200).ok, false, "stale");
  assert.equal(verifyRequestAuth("v1 signer=x ts=1 nonce=zz sig=00", sdk.post.req, 1).ok, false, "malformed");
});

function setup() {
  const router = { seed: new Uint8Array(32).fill(3) };
  const nodeKey = { seed: new Uint8Array(32).fill(9) };
  const provider = publicKeyOf({ seed: new Uint8Array(32).fill(8) });
  const engine = new CuspPaymentEngine({ backends: memoryBackends({ ledger: { routerKey: router } }) });
  const nonces = new Set<string>();
  const deps: NodeVouchersDeps = {
    ledger: () => ({ latest: (p) => engine.latestVoucher(p), snapshot: (p) => engine.providerLedger(p) }),
    isProviderSigner: async (p, s) => p === provider && s === publicKeyOf(nodeKey),
    useNonce: async (_p, s, n) => !nonces.has(`${s}:${n}`) && !!nonces.add(`${s}:${n}`),
    chain: { mint: "HChhqFwh1r8XC2kj6AzsPK1GUShYbCQQL5URYNxnMrum", treasuryOwner: "Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP", cluster: "localnet" },
  };
  const get = (key: { seed: Uint8Array }, owner = provider, nonce?: string, signedPath = "/v1/node/vouchers") =>
    handleNodeVouchers(new Request(`https://api.cusp.test/v1/node/vouchers?provider=${owner}`, { headers: { "x-cusp-auth": signRequest(key, { method: "GET", path: signedPath, owner, channel: null, body: "" }, undefined, nonce) } }), deps);
  return { engine, provider, nodeKey, get, router };
}

test("a provider's receipt key reads its latest voucher and ledger", async () => {
  const { engine, provider, nodeKey, get } = setup();
  await engine.attachProviderChannel(provider, { address: "9rqa5pZY64t9QsdbkkQpxrw1ZsNsDk7QGoauFgi9HyTx", depositMicro: "5000000" });
  await engine.creditProvider(provider, 120_000n, "r1");
  await engine.creditProvider(provider, 80_000n, "r2");
  await engine.withholdProvider(provider, "r3", 50_000n, "response hash mismatch");
  const res = await get(nodeKey);
  assert.equal(res.status, 200);
  const body = (await res.json()) as NodeVouchersBody;
  assert.equal(body.voucher?.cumulative, "200000");
  assert.equal(body.ledger.withheldMicro, "50000");
  assert.equal(body.treasuryOwner, "Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP");
});

test("other keys, other providers, replays and unsigned requests are refused", async () => {
  const { provider, nodeKey, get, router } = setup();
  assert.equal((await get(router)).status, 403, "a key the provider did not register");
  assert.equal((await get(nodeKey, publicKeyOf(router))).status, 403, "the node's key for another provider");
  assert.equal((await get(nodeKey, provider, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).status, 200);
  assert.equal((await get(nodeKey, provider, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).status, 401, "replayed nonce");
  const unsigned = await handleNodeVouchers(new Request(`https://api.cusp.test/v1/node/vouchers?provider=${provider}`), {} as NodeVouchersDeps);
  assert.equal(unsigned.status, 401);
  assert.equal((await get(nodeKey, provider, undefined, "/v1/node/other")).status, 401, "signature over another path");
});

test("ProviderLedger nonces are single use within the window and swept after", async () => {
  const { ProviderLedgerCore } = await import("../../src/payments/provider-ledger");
  const { MemoryStorage } = await import("../../src/payments/storage");
  let now = 1_000_000;
  const store = new MemoryStorage();
  const l = new ProviderLedgerCore(store, { routerKey: { seed: new Uint8Array(32).fill(3) }, now: () => now });
  await l.ensure("p");
  assert.equal(await l.useNonce("k", "n1"), true);
  assert.equal(await l.useNonce("k", "n1"), false);
  assert.equal(await l.useNonce("k2", "n1"), true, "per signer");
  now += 301_000;
  assert.equal(await l.useNonce("k", "n2"), true);
  assert.equal((await store.list({ prefix: "nonce:" })).size, 1, "expired nonces swept");
  assert.equal(await l.useNonce("k", "n1"), true, "usable again after the window (the skew check refuses it anyway)");
});
