/** What the verifier's reports and status changes do: tiers on endpoints, organic traffic, and what the relay refuses. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";

import { Hono } from "hono";

import { publicKeyOf, signDetached } from "@cusp/sdk/receipt-v1";

import { providerAddress } from "../src/chain/registry";
import type { Env } from "../src/env";
import { ApiError } from "../src/errors";
import { buildTransaction, concat, findProgramAddress, keySigner, SYSTEM_PROGRAM, toBase64, u64le, u32le, type Instruction } from "../src/payments/solana";
import { organicTraffic, registerVerifierRoutes, verifierAuthMessage } from "../src/verifier/routes";
import { checkStatusTx, SET_PROVIDER_STATUS_DISCRIMINATOR } from "../src/verifier/status-tx";
import { d1 } from "./support/d1";

const PROGRAM = "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE";
const ROOT = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const MODEL = "qwen/qwen3-8b";
const seed = new Uint8Array(32).fill(7);
const signer = keySigner(seed);
const addr = (b: number) => publicKeyOf({ seed: new Uint8Array(32).fill(b) });
const [PROVIDER, OTHER, NODE] = [addr(1), addr(2), addr(3)];

let db: D1Database;
let nonce = 0;
const app = new Hono<{ Bindings: Env }>();
app.onError((e, c) => c.json({ code: e instanceof ApiError ? e.code : String(e) }, (e instanceof ApiError ? e.status : 500) as 400));
registerVerifierRoutes(app);
const send = async (method: string, path: string, body = "") => {
  const ts = Math.floor(Date.now() / 1000);
  const n = (++nonce).toString(16).padStart(32, "0");
  const sig = signDetached({ seed }, verifierAuthMessage(method, path, ts, n, body));
  const r = await app.request(`http://x${path}`, { method, headers: { "x-cusp-verifier": `v1 signer=${signer.publicKey} ts=${ts} nonce=${n} sig=${sig}` }, ...(body ? { body } : {}) }, { DB: db, VERIFIER_KEYS: signer.publicKey, SOLANA_RPC_URL: "http://rpc.invalid" } as unknown as Env);
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const statusIx = (provider: string, status: number): Instruction => ({
  programId: PROGRAM,
  data: concat(SET_PROVIDER_STATUS_DISCRIMINATOR, Uint8Array.of(status), new Uint8Array(32).fill(9)),
  keys: [{ pubkey: signer.publicKey, isSigner: true, isWritable: false }, { pubkey: findProgramAddress([new TextEncoder().encode("config")], PROGRAM)[0], isSigner: false, isWritable: false }, { pubkey: providerAddress(provider), isSigner: false, isWritable: true }],
});
const tx = async (...ixs: Instruction[]) => (await buildTransaction(signer, ixs, SYSTEM_PROGRAM)).wire;

beforeEach(async () => {
  db = d1();
  for (const [provider, node, tier] of [[PROVIDER, NODE, "signed"], [OTHER, addr(4), "signed"], [PROVIDER, addr(5), "upstream-attested"]] as const)
    await db.prepare("INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, status, tier, connected, last_seen) VALUES (?, ?, ?, 'n', 'independent', ?, 'int4', 32768, 8192, 'probation', ?, 1, 1)").bind(node, MODEL, provider, ROOT, tier).run();
});

const tierOf = async (node: string) => (await db.prepare("SELECT tier, score_bps FROM endpoints WHERE signer = ?").bind(node).first<{ tier: string; score_bps: number }>())!;
const endpointReport = (o: Record<string, unknown>) => ({ kind: "endpoint", id: `r${++nonce}`, at: 1000, endpoint: { provider: PROVIDER, model: MODEL, manifestRoot: ROOT }, tier: "audited", scoreBps: null, coverage: {}, flags: [], ...o });
const post = (...items: unknown[]) => send("POST", "/v1/verifier/reports", JSON.stringify({ items }));

test("an endpoint report sets that provider's tier and score, not another's, and an older one changes nothing", async () => {
  assert.equal((await post(endpointReport({}))).status, 200);
  assert.deepEqual({ ...(await tierOf(NODE)) }, { tier: "audited", score_bps: 5000 }, "no score in the report leaves it");
  assert.equal((await tierOf(addr(4))).tier, "signed");
  assert.equal((await tierOf(addr(5))).tier, "upstream-attested");
  await post(endpointReport({ at: 900, tier: "signed" }));
  assert.equal((await tierOf(NODE)).tier, "audited");
  await post(endpointReport({ at: 1100, tier: "metered", scoreBps: 7100 }), endpointReport({ at: 1200, tier: "gold" }), endpointReport({ at: 1300, tier: "upstream-attested" }));
  assert.deepEqual({ ...(await tierOf(NODE)) }, { tier: "metered", score_bps: 7100 });
});

test("admission is reported per node: two nodes of one provider each keep their latest", async () => {
  const report = (node: string, at: number, passed: boolean) => ({ kind: "admission", id: `a${++nonce}`, at, provider: PROVIDER, signer: node, model: MODEL, manifestRoot: ROOT, passed, checks: [] });
  await post(report(NODE, 1, false), report(NODE, 2, true), report(OTHER, 3, false));
  const r = await send("GET", `/v1/node/admission?provider=${PROVIDER}`);
  assert.deepEqual((r.body.reports as { signer: string; passed: boolean }[]).map((x) => [x.signer, x.passed]).sort(), [[NODE, true], [OTHER, false]].sort());
});

test("organic traffic leaves out the verifier's accounts and the provider itself; small buyers do not count as buyers", async () => {
  const add = (account: string, billed: number, n = 1) => Promise.all(Array.from({ length: n }, () => db.prepare("INSERT INTO requests (id, account, provider, model, status, billed_micro, created_at) VALUES (?, ?, ?, ?, 'ok', ?, 1)").bind(`q${++nonce}`, account, PROVIDER, MODEL, String(billed)).run()));
  await add("verifier", 500_000, 3);
  await add(PROVIDER, 500_000, 2);
  await add("buyer-a", 50_000, 2);
  await add("buyer-b", 99_999);
  assert.deepEqual(await organicTraffic(db, PROVIDER, ["verifier"]), { organicRequests: 3, distinctBuyers: 1 });
  assert.deepEqual(await organicTraffic(db, OTHER, []), { organicRequests: 0, distinctBuyers: 0 });
});

test("the status relay takes one set_provider_status to Probation or Active, and nothing else", async () => {
  const idl = JSON.parse(readFileSync(new URL("../../sdk/src/program/idl/cusp.json", import.meta.url), "utf8")) as { instructions: { name: string; discriminator: number[] }[] };
  assert.deepEqual([...SET_PROVIDER_STATUS_DISCRIMINATOR], idl.instructions.find((i) => i.name === "set_provider_status")!.discriminator);
  assert.equal(checkStatusTx(await tx(statusIx(PROVIDER, 1)), PROVIDER), "probation");
  assert.equal(checkStatusTx(await tx(statusIx(PROVIDER, 2)), PROVIDER), "active");
  const transfer: Instruction = { programId: SYSTEM_PROGRAM, data: concat(u32le(2), u64le(1n)), keys: [{ pubkey: signer.publicKey, isSigner: true, isWritable: true }, { pubkey: OTHER, isSigner: false, isWritable: true }] };
  const bad: [string, Uint8Array, RegExp][] = [
    ["suspended", await tx(statusIx(PROVIDER, 3)), /probation or active/],
    ["another provider", await tx(statusIx(OTHER, 1)), /another provider/],
    ["a transfer", await tx(transfer), /one instruction/],
    ["a transfer beside it", await tx(statusIx(PROVIDER, 1), transfer), /one instruction/],
    ["another instruction", await tx({ ...statusIx(PROVIDER, 1), data: new Uint8Array(41) }), /only set_provider_status/],
  ];
  for (const [what, wire, why] of bad) {
    assert.throws(() => checkStatusTx(wire, PROVIDER), why, what);
    const r = await send("POST", "/v1/verifier/status", JSON.stringify({ provider: PROVIDER, tx: toBase64(wire) }));
    assert.deepEqual([r.status, r.body.code], [400, "invalid_transaction"], what);
  }
  assert.equal((await app.request("http://x/v1/verifier/status", { method: "POST", body: "{}" }, { DB: db, VERIFIER_KEYS: signer.publicKey } as unknown as Env)).status, 401);
});
