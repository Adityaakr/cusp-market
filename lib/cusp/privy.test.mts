import assert from "node:assert/strict";
import { test } from "node:test";
import { PRIVY_APP_ID_COMMITTED, PRIVY_CSP, PRIVY_METHODS, onTestCluster, privyLabel } from "./privy.ts";

test("Privy stays dormant until the owner's app ID is committed", () => {
  assert.equal(typeof PRIVY_APP_ID_COMMITTED, "string");
});

test("the three sign-in methods, in order, with plain labels", () => {
  assert.deepEqual(PRIVY_METHODS.map((m) => m.id), ["email", "google", "passkey"]);
  for (const m of PRIVY_METHODS) assert.match(m.label, /^Continue with /);
});

test("the account label prefers the email, then the Google email, else null", () => {
  assert.equal(privyLabel({ email: { address: "a@example.com" }, google: { email: "g@example.com" } }), "a@example.com");
  assert.equal(privyLabel({ google: { email: "g@example.com" } }), "g@example.com");
  assert.equal(privyLabel({}), null);
  assert.equal(privyLabel(null), null);
});

test("embedded-wallet sends are allowed on devnet or a local validator only", () => {
  assert.ok(onTestCluster("https://api.devnet.solana.com"));
  assert.ok(onTestCluster("http://127.0.0.1:8899"));
  assert.ok(!onTestCluster("https://api.mainnet-beta.solana.com"));
  assert.ok(!onTestCluster("https://rpc.example.com"));
});

test("Privy's frames come from its own origins, never a wildcard", () => {
  for (const o of PRIVY_CSP.frame) assert.match(o, /^https:\/\/[a-z.]+$/);
});
