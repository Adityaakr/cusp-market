import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCOUNT_SESSION_KEY, accountLabel, embeddedKeyStorageKey, normalizeEmail, savedAccountEmails } from "./account.ts";

test("emails are trimmed and lower-cased, so one person gets one key", () => {
  assert.equal(normalizeEmail("  Dev@Example.COM "), "dev@example.com");
  assert.equal(embeddedKeyStorageKey("Dev@Example.com"), embeddedKeyStorageKey("dev@example.com "));
  assert.equal(embeddedKeyStorageKey("dev@example.com"), "cusp.account.key.dev@example.com");
  assert.notEqual(embeddedKeyStorageKey("a@example.com"), embeddedKeyStorageKey("b@example.com"));
});

test("the session key never collides with a per-email key", () => {
  assert.ok(!embeddedKeyStorageKey("x@example.com").startsWith(`${ACCOUNT_SESSION_KEY}.`));
  assert.notEqual(ACCOUNT_SESSION_KEY, embeddedKeyStorageKey(""));
});

test("saved email accounts are found from storage keys, and nothing else is", () => {
  const keys = ["cusp.wallet.name", "cusp.account.email", "cusp.account.key.b@example.com", "cusp.local.wallet", "cusp.account.key.a@example.com", "cusp.account.key.", "cusp.account.key.junk"];
  assert.deepEqual(savedAccountEmails(keys), ["a@example.com", "b@example.com"]);
  assert.deepEqual(savedAccountEmails([]), []);
});

test("the account label shows the email, or a shortened address for a wallet", () => {
  assert.equal(accountLabel({ email: "dev@example.com", address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }), "dev@example.com");
  assert.equal(accountLabel({ email: null, address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }), "9xQe…VFin");
});
