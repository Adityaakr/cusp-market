import assert from "node:assert/strict";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519";
import { encodeBase58 } from "@cusp/sdk/base58";
import { checkVerifierAuth, verifierAuthMessage } from "../src/verifier/routes";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("verifier auth: signed by a listed key, fresh, and over method, path, time, nonce and body", () => {
  const seed = ed25519.utils.randomSecretKey();
  const signer = encodeBase58(ed25519.getPublicKey(seed));
  const now = 1_800_000_000;
  const nonce = "0123456789abcdef0123456789abcdef";
  const header = (method: string, path: string, body: string, ts = now) => `v1 signer=${signer} ts=${ts} nonce=${nonce} sig=${hex(ed25519.sign(verifierAuthMessage(method, path, ts, nonce, body), seed))}`;
  const h = header("POST", "/v1/verifier/reports", '{"items":[]}');
  assert.deepEqual(checkVerifierAuth(h, "POST", "/v1/verifier/reports", '{"items":[]}', [signer], now), { ok: true, signer, nonce });
  assert.equal(checkVerifierAuth(h, "POST", "/v1/verifier/reports", '{"items":[1]}', [signer], now).ok, false, "body is covered");
  assert.equal(checkVerifierAuth(h, "GET", "/v1/verifier/reports", '{"items":[]}', [signer], now).ok, false, "method is covered");
  assert.equal(checkVerifierAuth(h, "POST", "/v1/verifier/reports", '{"items":[]}', ["someone-else"], now).ok, false, "unlisted key");
  assert.equal(checkVerifierAuth(h, "POST", "/v1/verifier/reports", '{"items":[]}', [signer], now + 121).ok, false, "stale");
  assert.equal(checkVerifierAuth(undefined, "GET", "/v1/verifier/feed", "", [signer], now).ok, false);
  assert.equal(checkVerifierAuth(header("GET", "/v1/verifier/feed?after=3", ""), "GET", "/v1/verifier/feed?after=3", "", [signer], now).ok, true, "query is part of the path");
});
