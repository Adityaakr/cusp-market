import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCOUNT_BACKEND,
  ACCOUNT_SESSION_KEY,
  BROWSER_BACKEND,
  accountLabel,
  embeddedKeyStorageKey,
  isValidEmail,
  normalizeEmail,
} from "./account.ts";

test("emails are trimmed and lower-cased, so one person gets one key", () => {
  assert.equal(normalizeEmail("  Dev@Example.COM "), "dev@example.com");
  assert.equal(embeddedKeyStorageKey("Dev@Example.com"), embeddedKeyStorageKey("dev@example.com "));
  assert.equal(embeddedKeyStorageKey("dev@example.com"), "cusp.account.key.dev@example.com");
  assert.notEqual(embeddedKeyStorageKey("a@example.com"), embeddedKeyStorageKey("b@example.com"));
});

test("only address-shaped input passes", () => {
  for (const ok of ["you@example.com", " A.B+c@sub.example.org "]) assert.ok(isValidEmail(ok), ok);
  for (const bad of ["", "you", "you@", "@example.com", "you@example", "you @example.com", "a@b@c.com"]) assert.ok(!isValidEmail(bad), bad);
});

test("the session key never collides with a per-email key", () => {
  assert.ok(!embeddedKeyStorageKey("x@example.com").startsWith(`${ACCOUNT_SESSION_KEY}.`));
  assert.notEqual(ACCOUNT_SESSION_KEY, embeddedKeyStorageKey(""));
});

test("the account label shows the email, or a shortened address for a wallet", () => {
  assert.equal(accountLabel({ email: "dev@example.com", address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }), "dev@example.com");
  assert.equal(accountLabel({ email: null, address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }), "9xQe…VFin");
});

test("this build's backend says plainly that nothing is verified (K9 seam)", () => {
  assert.equal(ACCOUNT_BACKEND, BROWSER_BACKEND);
  assert.equal(BROWSER_BACKEND.verifiesEmail, false);
  assert.match(BROWSER_BACKEND.disclosure, /No email is sent and none is verified/);
  assert.match(BROWSER_BACKEND.disclosure, /in this browser/);
});
