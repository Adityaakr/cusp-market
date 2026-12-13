import assert from "node:assert/strict";
import { test } from "node:test";
import { base58Encode, keypairFromSecret, sign, utf8, verify } from "./crypto.ts";
import { serverKey, verifyNative } from "./ed25519-native.ts";

const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const msg = utf8("cusp-receipt:v1 test");

test("a seeded native key has the same address as the pure-JS key", async () => {
  const k = await serverKey(seed);
  assert.equal(k.address, keypairFromSecret(seed).address);
});

test("native signatures check out with the pure-JS verifier and the reverse", async () => {
  const k = await serverKey(seed);
  const sig = base58Encode(await k.sign(msg));
  assert.ok(verify(sig, msg, k.address));
  const jsSig = base58Encode(sign(msg, keypairFromSecret(seed).secret));
  assert.equal(sig, jsSig, "Ed25519 is deterministic");
  assert.ok(await verifyNative(jsSig, msg, k.address));
});

test("a random native key signs and verifies", async () => {
  const k = await serverKey(null);
  const sig = base58Encode(await k.sign(msg));
  assert.ok(await verifyNative(sig, msg, k.address));
});

test("bad signatures, keys and messages fail", async () => {
  const k = await serverKey(seed);
  const sig = base58Encode(await k.sign(msg));
  assert.equal(await verifyNative(sig, utf8("other"), k.address), false);
  assert.equal(await verifyNative(sig, msg, (await serverKey(null)).address), false);
  assert.equal(await verifyNative("not-base58-0OIl", msg, k.address), false);
  assert.equal(await verifyNative(sig, msg, base58Encode(new Uint8Array(32))), false);
  assert.equal(await verifyNative(base58Encode(new Uint8Array(10)), msg, k.address), false);
});
