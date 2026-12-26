import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PRIVY_APP_ID_COMMITTED, PRIVY_CSP, onTestCluster, privyLabel } from "./privy.ts";

test("the site and the gateway name the same Privy app", () => {
  const gateway = readFileSync(new URL("../../api/wrangler.jsonc", import.meta.url), "utf8");
  assert.equal(/"PRIVY_APP_ID": "([^"]*)"/.exec(gateway)?.[1], PRIVY_APP_ID_COMMITTED);
  assert.ok(!/"PRIVY_APP_SECRET"\s*:/.test(gateway), "the secret is a Worker secret, never a var");
});

test("the account label is the email, else null", () => {
  assert.equal(privyLabel({ email: { address: "a@example.com" } }), "a@example.com");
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
