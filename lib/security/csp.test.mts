import assert from "node:assert/strict";
import { test } from "node:test";

import { newNonce, pageHeaders, siteCsp } from "./csp.ts";

const directives = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0]!, d.split(" ").slice(1)]));

test("scripts run only from the site itself or with this response's nonce", () => {
  const d = directives(siteCsp("abc"));
  assert.deepEqual(d.get("script-src"), ["'self'", "'nonce-abc'"]);
  assert.deepEqual(d.get("script-src-attr"), ["'none'"]);
  for (const k of ["object-src", "base-uri", "frame-ancestors", "frame-src"]) assert.deepEqual(d.get(k), ["'none'"], k);
  assert.ok(!siteCsp("abc").includes("unsafe-eval"));
});

test("a nonce is 128 random bits, new each time", () => {
  const n = new Set(Array.from({ length: 100 }, newNonce));
  assert.equal(n.size, 100);
  for (const x of n) assert.match(x, /^[A-Za-z0-9+/]{22}==$/);
});

test("a page is never cached apart from its policy", () => {
  const h = pageHeaders(new Headers({ "content-type": "text/html", etag: '"x"', "last-modified": "now", "content-length": "10", "cache-control": "s-maxage=31536000", "x-frame-options": "DENY" }), "n");
  assert.equal(h.get("cache-control"), "private, no-cache");
  for (const k of ["etag", "last-modified", "content-length"]) assert.equal(h.get(k), null);
  assert.equal(h.get("x-frame-options"), "DENY");
  assert.match(h.get("content-security-policy")!, /nonce-n'/);
});

test("with Privy set up, only its own frames and captcha script are added", () => {
  const d = directives(siteCsp("abc", true));
  assert.deepEqual(d.get("frame-src"), ["https://auth.privy.io", "https://verify.walletconnect.com", "https://verify.walletconnect.org", "https://challenges.cloudflare.com"]);
  assert.deepEqual(d.get("script-src"), ["'self'", "'nonce-abc'", "https://challenges.cloudflare.com"]);
  assert.deepEqual(d.get("frame-ancestors"), ["'none'"]);
  assert.ok(!siteCsp("abc", true).includes("unsafe-eval"));
  assert.deepEqual(directives(siteCsp("abc", false)).get("frame-src"), ["'none'"]);
});
