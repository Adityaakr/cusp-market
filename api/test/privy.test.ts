/** Email sign-in (src/auth/privy.ts): only a fresh token Privy signed for our app opens a session, for its own wallet. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { PrivyVerifier, privyConfig } from "../src/auth/privy";
import { ApiError } from "../src/errors";

const APP = "cmtestapp0000000000000000";
const USER = "did:privy:cmuser000000000000000000";
const WALLET = "8Xk6jfjZRAnw1txVJZpbPjv8LiMThYu2iwpMFpoeEYmw";
const SECOND = "65bKVE1XLKDmovuDmktJCa6HGxeK5Fs6CeBdHpc7fLTx";
const LINKED = "7DLryc5PSPoNpYweiYpeYVXfHnWqJEKY6URW9z18GBCt";
const cfg = { appId: APP, appSecret: "app-secret" };
const now = () => Math.floor(Date.now() / 1000);
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

const pair = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
const ours = await pair();
const theirs = await pair();
const jwk = { ...((await crypto.subtle.exportKey("jwk", ours.publicKey)) as JsonWebKey), kid: "k1", alg: "ES256" };

async function token(claims: Record<string, unknown> = {}, head: Record<string, unknown> = {}, by = ours): Promise<string> {
  const h = b64({ alg: "ES256", typ: "JWT", kid: "k1", ...head });
  const p = b64({ sid: "s", iss: "privy.io", aud: APP, sub: USER, iat: now() - 5, exp: now() + 3600, ...claims });
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, by.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${Buffer.from(sig).toString("base64url")}`;
}

const embedded = (address: string, wallet_index: number) => ({ type: "wallet", chain_type: "solana", wallet_client_type: "privy", connector_type: "embedded", address, wallet_index });
const accounts: Record<string, unknown>[] = [
  { type: "email", address: "a@example.com" },
  { type: "wallet", chain_type: "solana", wallet_client_type: "phantom", connector_type: "solana_adapter", address: LINKED },
  { type: "wallet", chain_type: "ethereum", wallet_client_type: "privy", connector_type: "embedded", address: "0xabc", wallet_index: 0 },
  embedded(SECOND, 1),
  embedded(WALLET, 0),
];

function privy(o: { user?: () => Response; keys?: () => Response } = {}) {
  const calls: { url: string; headers: Headers }[] = [];
  const v = new PrivyVerifier(async (url, init) => {
    calls.push({ url, headers: new Headers(init?.headers) });
    if (url.endsWith("/jwks.json")) return o.keys?.() ?? Response.json({ keys: [jwk] });
    return o.user?.() ?? Response.json({ id: USER, linked_accounts: accounts });
  });
  return { v, calls };
}
const fails = (status: number, code: string) => (e: unknown) => e instanceof ApiError && e.status === status && e.code === code;

test("email sign-in is off until both the app ID and its secret are set", () => {
  assert.equal(privyConfig({}), null);
  assert.equal(privyConfig({ PRIVY_APP_ID: APP }), null);
  assert.equal(privyConfig({ PRIVY_APP_SECRET: "x" }), null);
  assert.deepEqual(privyConfig({ PRIVY_APP_ID: APP, PRIVY_APP_SECRET: "x\n" }), { appId: APP, appSecret: "x" });
});

test("a good token opens the user's own embedded Solana wallet, read with the app secret", async () => {
  const { v, calls } = privy();
  assert.equal((await v.signIn(cfg, await token())).wallet, WALLET);
  assert.equal((await v.signIn(cfg, await token(), SECOND)).wallet, SECOND);
  assert.equal(calls.filter((c) => c.url.endsWith("jwks.json")).length, 1, "keys are fetched once");
  const read = calls.find((c) => c.url.includes("/users/"))!;
  assert.equal(read.url, `https://api.privy.io/v1/users/${encodeURIComponent(USER)}`);
  assert.equal(read.headers.get("authorization"), `Basic ${btoa(`${APP}:app-secret`)}`);
  assert.equal(read.headers.get("privy-app-id"), APP);
  assert.ok(!calls[0]!.headers.has("authorization"), "the secret goes only where it is needed");
});

test("another wallet, even one the user linked, is refused", async () => {
  const { v } = privy();
  await assert.rejects(v.signIn(cfg, await token(), LINKED), fails(401, "signin_failed"));
  await assert.rejects(v.signIn(cfg, await token(), "11111111111111111111111111111111"), fails(401, "signin_failed"));
});

test("forged, foreign, expired and malformed tokens are refused before Privy is asked about a user", async () => {
  const { v, calls } = privy();
  const good = await token();
  const [h, p, s] = good.split(".") as [string, string, string];
  const bad = [
    await token({}, {}, theirs),
    await token({ aud: "another-app" }),
    await token({ iss: "evil.example" }),
    await token({ exp: now() - 120 }),
    await token({ exp: undefined }),
    await token({ iat: now() + 600 }),
    await token({ sub: "../apps" }),
    await token({}, { kid: "unknown" }),
    await token({}, { alg: "none" }),
    await token({}, { alg: "HS256" }),
    `${h}.${b64({ iss: "privy.io", aud: APP, sub: "did:privy:someoneelse", iat: now(), exp: now() + 60 })}.${s}`,
    `${h}.${p}.`,
    `${h}.${p}`,
    `${good}.x`,
    "",
    "v1.a.b",
  ];
  for (const [i, t] of bad.entries()) await assert.rejects(v.signIn(cfg, t), fails(401, "signin_failed"), `case ${i}`);
  assert.equal(calls.filter((c) => c.url.includes("/users/")).length, 0);
  assert.equal(calls.length, 1, "unknown key ids do not refetch the keys each time");
});

test("a user without a wallet yet, a deleted user, and Privy being down each say so", async () => {
  const none = privy({ user: () => Response.json({ id: USER, linked_accounts: accounts.slice(0, 3) }) });
  await assert.rejects(none.v.signIn(cfg, await token()), fails(409, "email_wallet_missing"));
  await assert.rejects(privy({ user: () => new Response("", { status: 404 }) }).v.signIn(cfg, await token()), fails(401, "signin_failed"));
  for (const user of [() => new Response("", { status: 500 }), () => new Response("", { status: 401 }), () => Response.json({ id: "did:privy:other", linked_accounts: accounts }), () => { throw new TypeError("down"); }])
    await assert.rejects(privy({ user }).v.signIn(cfg, await token()), fails(503, "email_signin_unavailable"));
  await assert.rejects(privy({ keys: () => new Response("", { status: 502 }) }).v.signIn(cfg, await token()), fails(503, "email_signin_unavailable"));
});
