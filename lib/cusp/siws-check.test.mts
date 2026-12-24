import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSignInMessage } from "./siws-check.ts";

const ADDR = "EpZkjC8GRdVzNLop6dpx1c6dVdo4chtqJQpch1JrFSwJ";
const NOW = 1_798_000_000;
const iso = (s: number) => new Date(s * 1000).toISOString();

function msg(over: Partial<Record<"host" | "addr" | "statement" | "uri" | "chain" | "nonce", string>> & { issued?: number; expires?: number; extra?: string } = {}) {
  const host = over.host ?? "cusp.fi";
  return [
    `${host} wants you to sign in with your Solana account:`,
    over.addr ?? ADDR,
    "",
    over.statement ?? "Sign in to CUSP.",
    "",
    `URI: ${over.uri ?? `https://${host}`}`,
    "Version: 1",
    `Chain ID: ${over.chain ?? "devnet"}`,
    `Nonce: ${over.nonce ?? "4h8sQx2Kq9VdJm3P"}`,
    `Issued At: ${iso(over.issued ?? NOW)}`,
    `Expiration Time: ${iso(over.expires ?? NOW + 300)}`,
    ...(over.extra ? [over.extra] : []),
  ].join("\n");
}

const ok = { address: ADDR, host: "cusp.fi", now: NOW };

test("checkSignInMessage accepts the gateway's challenge for this site and account", () => {
  assert.equal(checkSignInMessage(msg(), ok), null);
  assert.equal(checkSignInMessage(msg({ host: "localhost:3217", uri: "http://localhost:3217" }), { ...ok, host: "localhost:3217" }), null);
});

test("checkSignInMessage refuses another site, account, statement, chain or URI", () => {
  assert.match(checkSignInMessage(msg({ host: "evil.example" }), ok)!, /evil\.example, not cusp\.fi/);
  assert.match(checkSignInMessage(msg({ addr: "11111111111111111111111111111111" }), ok)!, /different account/);
  assert.match(checkSignInMessage(msg({ statement: "Approve a transfer of 100 USDC." }), ok)!, /statement/);
  assert.match(checkSignInMessage(msg({ chain: "solana:mainnet" }), ok)!, /chain/);
  assert.match(checkSignInMessage(msg({ uri: "https://evil.example" }), ok)!, /URI/);
  assert.match(checkSignInMessage(msg({ nonce: "x" }), ok)!, /nonce/);
});

test("checkSignInMessage refuses extra lines, expired, future and overlong windows", () => {
  assert.match(checkSignInMessage(msg({ extra: "Resources:" }), ok)!, /not a CUSP sign-in/);
  assert.match(checkSignInMessage(msg({ issued: NOW - 600, expires: NOW - 1 }), ok)!, /expired/);
  assert.match(checkSignInMessage(msg({ issued: NOW + 3600, expires: NOW + 3900 }), ok)!, /issued just now/);
  assert.match(checkSignInMessage(msg({ expires: NOW + 86_400 }), ok)!, /too long/);
  assert.match(checkSignInMessage("hello", ok)!, /not a CUSP sign-in/);
});
