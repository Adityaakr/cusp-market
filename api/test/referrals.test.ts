/** Provider referrals (src/referrals): invite codes, accepting an invite, what never counts, and when one counts. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Hono } from "hono";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import type { Env } from "../src/env";
import { ApiError } from "../src/errors";
import { CODE_RE, correctRequests, newCode, normalCode, refreshReferrals } from "../src/referrals/rules";
import { registerReferralRoutes } from "../src/referrals/routes";
import { d1 } from "./support/d1";

const addr = (b: number) => publicKeyOf({ seed: new Uint8Array(32).fill(b) });
const [ADA, BOB, CAT, BUYER, VERIFIER] = [addr(1), addr(2), addr(3), addr(4), addr(5)];

let db: D1Database;
let env: Env & Record<string, unknown>;
beforeEach(() => {
  db = d1();
  env = { DB: db, VERIFIER_ACCOUNTS: VERIFIER, REFERRAL_MIN_REQUESTS: "3" } as unknown as Env & Record<string, unknown>;
});

const app = new Hono<{ Bindings: Env }>();
app.onError((e, c) => (e instanceof ApiError ? c.json({ code: e.code }, e.status as 400) : c.json({ code: "error", message: String(e) }, 500)));
registerReferralRoutes(app, {
  session: async (c) => {
    const s = c.req.header("authorization");
    if (!s) throw new ApiError(401, "authentication_error", "missing_session", "sign in");
    return s;
  },
  ipHash: async (c) => c.req.header("x-ip") ?? "ip-default",
});
const call = async (method: string, path: string, o: { as?: string; ip?: string; body?: unknown } = {}) => {
  const r = await app.request(`http://x${path}`, { method, headers: { ...(o.as ? { authorization: o.as } : {}), ...(o.ip ? { "x-ip": o.ip } : {}) }, ...(o.body ? { body: JSON.stringify(o.body) } : {}) }, env);
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

const node = (signer: string, provider: string) =>
  db.prepare("INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, status, connected, last_seen) VALUES (?, 'm', ?, ?, 'independent', 'r', 'int4', 8192, 4096, 'probation', 1, 1)").bind(signer, provider, `${provider.slice(0, 4)} box`).run();
const onChain = (provider: string, status: string, signers: string[] = []) =>
  db.prepare("INSERT OR REPLACE INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES (?, ?, ?, '1', ?, '{}', 1)").bind(provider, `${provider.slice(0, 4)} chain`, status, JSON.stringify(signers)).run();
let reqN = 0;
const served = (provider: string, account: string, o: { status?: string; billed?: string; at?: number } = {}) => {
  const id = `req${++reqN}`;
  return db
    .prepare("INSERT INTO requests (id, account, provider, model, status, billed_micro, created_at) VALUES (?, ?, ?, 'm', ?, ?, ?)")
    .bind(id, account, provider, o.status ?? "ok", o.billed ?? "1000", o.at ?? Date.now())
    .run()
    .then(() => id);
};
const report = (id: string, kind: string, provider: string, body: Record<string, unknown>, at = Date.now()) =>
  db.prepare("INSERT INTO verifier_reports (id, kind, at, provider, body, received_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, kind, at, provider, JSON.stringify({ id, kind, at, ...body }), at).run();

/** ADA is a provider with an invite code made from network "ada-home". */
async function adaCode(): Promise<string> {
  await node("adaNode", ADA);
  const r = await call("POST", `/v1/providers/${ADA}/referrals/code`, { as: ADA, ip: "ada-home" });
  assert.equal(r.status, 200);
  return r.body.code as string;
}

test("codes are 8 Crockford characters, and typing slips are forgiven", () => {
  for (let i = 0; i < 50; i++) assert.match(newCode(), CODE_RE);
  assert.equal(normalCode(" ab0o-il12 "), "AB001112");
});

test("only a provider makes a code, only its own, and asking again returns the same one", async () => {
  assert.equal((await call("POST", `/v1/providers/${ADA}/referrals/code`, { as: ADA })).body.code, "not_a_provider");
  assert.equal((await call("POST", `/v1/providers/${ADA}/referrals/code`, { as: BOB })).status, 403);
  assert.equal((await call("POST", `/v1/providers/${ADA}/referrals/code`)).status, 401);
  const code = await adaCode();
  assert.match(code, CODE_RE);
  assert.equal((await call("POST", `/v1/providers/${ADA}/referrals/code`, { as: ADA })).body.code, code);
  const who = await call("GET", `/v1/referrals/${code.toLowerCase()}`);
  assert.deepEqual(who.body, { code, provider: ADA, name: `${ADA.slice(0, 4)} box` });
  assert.equal((await call("GET", "/v1/referrals/ZZZZZZZZ")).status, 404);
});

test("opening the link counts once per network", async () => {
  const code = await adaCode();
  assert.equal((await call("POST", `/v1/referrals/${code}/open`, { ip: "n1" })).body.first, true);
  assert.equal((await call("POST", `/v1/referrals/${code}/open`, { ip: "n1" })).body.first, false);
  await call("POST", `/v1/referrals/${code}/open`, { ip: "n2" });
  const r = await call("GET", `/v1/providers/${ADA}/referrals`);
  assert.deepEqual(r.body.totals, { opened: 2, joined: 0, counted: 0 });
});

test("accepting an invite records who invited whom, on both providers' records", async () => {
  const code = await adaCode();
  const r = await call("POST", "/v1/referrals/claim", { as: BOB, ip: "bob-home", body: { code } });
  assert.equal(r.status, 200);
  assert.equal(r.body.invited_by.provider, ADA);
  assert.equal(r.body.invited_by.state, "not_registered");
  // Registered on chain: joined, waiting for probation.
  await onChain(BOB, "probation");
  const ada = await call("GET", `/v1/providers/${ADA}/referrals`);
  assert.equal(ada.body.code, code);
  assert.equal(ada.body.invites.length, 1);
  assert.equal(ada.body.invites[0].provider, BOB);
  assert.equal(ada.body.invites[0].state, "waiting");
  assert.deepEqual(ada.body.totals, { opened: 0, joined: 1, counted: 0 });
  const bob = await call("GET", `/v1/providers/${BOB}/referrals`);
  assert.equal(bob.body.invited_by.provider, ADA);
  assert.equal(bob.body.code, null);
  // Once only, whoever asks.
  assert.equal((await call("POST", "/v1/referrals/claim", { as: BOB, ip: "bob-home", body: { code } })).body.code, "already_invited");
});

test("an invite to oneself, back to one's inviter, or after the start is refused", async () => {
  const code = await adaCode();
  assert.equal((await call("POST", "/v1/referrals/claim", { as: ADA, ip: "x", body: { code } })).body.code, "self_referral");
  // BOB joins through ADA; ADA cannot then join through BOB.
  await call("POST", "/v1/referrals/claim", { as: BOB, ip: "bob-home", body: { code } });
  await node("bobNode", BOB);
  const bobCode = (await call("POST", `/v1/providers/${BOB}/referrals/code`, { as: BOB, ip: "bob-home" })).body.code;
  assert.equal((await call("POST", "/v1/referrals/claim", { as: ADA, ip: "y", body: { code: bobCode } })).body.code, "mutual_referral");
  // Already past probation, or serving for over 14 days.
  await onChain(CAT, "active");
  assert.equal((await call("POST", "/v1/referrals/claim", { as: CAT, ip: "cat", body: { code } })).body.code, "already_active");
  await onChain(CAT, "probation");
  await served(CAT, BUYER, { at: Date.now() - 15 * 86_400_000 });
  assert.equal((await call("POST", "/v1/referrals/claim", { as: CAT, ip: "cat", body: { code } })).body.code, "invite_too_late");
  assert.equal((await call("POST", "/v1/referrals/claim", { as: CAT, ip: "cat", body: { code: "short" } })).body.code, "invalid_code");
});

test("the same network or the same node marks a referral as never counting", async () => {
  const code = await adaCode();
  const r = await call("POST", "/v1/referrals/claim", { as: BOB, ip: "ada-home", body: { code } });
  assert.equal(r.body.invited_by.state, "not_counted");
  assert.match(r.body.invited_by.reason, /network/);

  // CAT joins from elsewhere, then registers ADA's node key: excluded from then on, even after meeting the bar.
  await call("POST", "/v1/referrals/claim", { as: CAT, ip: "cat-home", body: { code } });
  await onChain(CAT, "active", ["adaNode"]);
  for (let i = 0; i < 3; i++) await served(CAT, BUYER);
  const ada = await call("GET", `/v1/providers/${ADA}/referrals`);
  const cat = ada.body.invites.find((v: { provider: string }) => v.provider === CAT);
  assert.equal(cat.state, "not_counted");
  assert.match(cat.reason, /same node/);
  assert.equal(ada.body.totals.counted, 0);
  // Joined means registered on chain, counted or not: CAT is, BOB is not.
  assert.equal(ada.body.totals.joined, 1);
});

test("only answered, billed requests from real buyers that the verifier did not flag are correct", async () => {
  const ok = await served(BOB, BUYER);
  await served(BOB, BUYER, { status: "error" });
  await served(BOB, BUYER, { billed: "0" });
  await served(BOB, BOB); // its own wallet
  await served(BOB, ADA); // the inviter
  await served(BOB, VERIFIER); // the verifier's canaries
  const recounted = await served(BOB, BUYER);
  const failedAudit = await served(BOB, BUYER);
  const passedAudit = await served(BOB, BUYER);
  await report("c1", "credit", BOB, { requestId: recounted });
  await report("a1", "audit", BOB, { requestId: failedAudit, ok: false });
  await report("a2", "audit", BOB, { requestId: passedAudit, ok: true });
  assert.equal(await correctRequests(db, BOB, ADA, [VERIFIER]), 2, `counted ${ok} and ${passedAudit}`);
});

test("a referral counts once probation is over and enough correct requests were served, and stays counted", async () => {
  const code = await adaCode();
  await call("POST", "/v1/referrals/claim", { as: BOB, ip: "bob-home", body: { code } });
  await onChain(BOB, "probation");
  for (let i = 0; i < 3; i++) await served(BOB, BUYER);
  let v = (await call("GET", `/v1/providers/${ADA}/referrals`)).body.invites[0];
  assert.equal(v.state, "waiting", "still on probation");
  assert.deepEqual(v.progress, { chain_status: "probation", probation_passed: false, correct_requests: 3, needed: 3, recent_fault: false });

  await onChain(BOB, "active");
  // A deterministic incident in the last 30 days holds it back.
  await report("i1", "incident", BOB, { severity: "deterministic", code: "receipt_fault" });
  v = (await call("GET", `/v1/providers/${ADA}/referrals`)).body.invites[0];
  assert.equal(v.state, "waiting");
  assert.equal(v.progress.recent_fault, true);
  await db.prepare("DELETE FROM verifier_reports WHERE id = 'i1'").run();

  // The cron records it without anyone looking.
  assert.equal(await refreshReferrals(db, env), 1);
  const after = (await call("GET", `/v1/providers/${ADA}/referrals`)).body;
  assert.equal(after.invites[0].state, "counted");
  assert.ok(after.invites[0].counted_at > 0);
  assert.deepEqual(after.totals, { opened: 0, joined: 1, counted: 1 });
  // A later slip does not undo it.
  await onChain(BOB, "suspended");
  assert.equal((await call("GET", `/v1/providers/${BOB}/referrals`)).body.invited_by.state, "counted");
  assert.equal(await refreshReferrals(db, env), 0);
});
