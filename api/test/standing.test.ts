/** How the verifier's results and the probation cap steer routing (verifier/standing.ts), on the real schema. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { toEndpoint, type EndpointRow } from "../src/directory/endpoints";
import { routeEndpoints, weightedOrder, type Endpoint } from "../src/routing/route";
import { DAY_MS, routedSince } from "../src/verifier/probation-cap";
import { loadStandings, REDUCED_WEIGHT, standingOf, withStanding } from "../src/verifier/standing";
import { d1 } from "./support/d1";

const ROOT = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const MODEL = "qwen/qwen3-8b";
const addr = (b: number) => publicKeyOf({ seed: new Uint8Array(32).fill(b) });
const [A, B, HOUSE] = [addr(1), addr(2), addr(3)];
const VERIFIER = addr(9);
const [NODE_A, NODE_B, NODE_H] = [addr(11), addr(12), addr(13)];
const NOW = Date.UTC(2026, 11, 25, 12);
const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
const needs = { tools: false, json: false, contextNeeded: 1000, maxTokens: 100 };

let db: D1Database;
let n = 0;

beforeEach(async () => {
  db = d1();
  n = 0;
  for (const [provider, node, operator, status] of [[A, NODE_A, "independent", "probation"], [B, NODE_B, "independent", "probation"], [HOUSE, NODE_H, "cusp", "active"]] as const)
    await db
      .prepare("INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, supports, price_in, price_out, price_cached, offer_version, status, routable, tier, connected, last_seen, capacity) VALUES (?, ?, ?, ?, ?, ?, 'int4', 32768, 8192, '{}', '50000', '200000', '50000', 1, ?, 1, 'signed', 1, ?, 4)")
      .bind(node, MODEL, provider, `p${node.slice(0, 4)}`, operator, ROOT, status, NOW)
      .run();
  for (const p of [A, B]) await db.prepare("INSERT INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES (?, 'p', 'probation', '10000000', '[]', '{}', 1)").bind(p).run();
});

const report = (kind: string, provider: string, at: number, body: Record<string, unknown>) =>
  db.prepare("INSERT INTO verifier_reports (id, kind, at, provider, model, manifest_root, body, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(`r${++n}`, kind, at, provider, MODEL, ROOT, JSON.stringify({ kind, at, ...body }), at).run();
const spend = (provider: string, micro: number, at = NOW - 1000, account = "buyer") =>
  db.prepare("INSERT INTO requests (id, account, provider, model, status, billed_micro, created_at) VALUES (?, ?, ?, ?, 'ok', ?, ?)").bind(`q${++n}`, account, provider, MODEL, String(micro), at).run();
const rows = async () => (await db.prepare("SELECT * FROM endpoints ORDER BY signer").all<EndpointRow>()).results;
const endpoints = async (verifierBuyer = false) => withStanding(await rows(), toEndpoint, await loadStandings(db, [VERIFIER], NOW, true), verifierBuyer);
const of = (eps: Endpoint[], node: string) => eps.find((e) => e.signer === node)!;

test("with no verifier result and no spend, every endpoint routes at full weight", async () => {
  const eps = await endpoints();
  assert.deepEqual(eps.map((e) => [e.weight, e.held]), [[1, undefined], [1, undefined], [1, undefined]]);
});

test("a failing flag in the latest endpoint report takes the endpoint out of routing, with the reason; a later clean report brings it back", async () => {
  await report("endpoint", A, NOW - 5000, { tier: "metered", flags: ["canary_band"], fixes: { canary_band: "Serve the pinned weights." } });
  const st = (await loadStandings(db, [VERIFIER], NOW, true)).of({ provider: A, signer: NODE_A, model: MODEL, manifest_root: ROOT });
  assert.equal(st.held?.code, "failed_verification");
  assert.match(st.reason!, /answers to test prompts fell outside the reference band\. Serve the pinned weights\./);
  const r = routeEndpoints(await endpoints(), undefined, needs, fees);
  assert.ok(!r.endpoints.some((e) => e.signer === NODE_A));
  assert.equal(r.dropped["failed verification"], 1);

  await report("endpoint", A, NOW - 1000, { tier: "audited", flags: [] });
  assert.equal(of(await endpoints(), NODE_A).held, undefined);
  assert.equal(of(await endpoints(), NODE_A).weight, 1);
});

test("a suspect endpoint and a node whose latest admission failed route at a quarter; a later passing admission restores it", async () => {
  await report("endpoint", A, NOW - 5000, { tier: "metered", flags: ["canary_suspect"] });
  await report("admission", B, NOW - 5000, { signer: NODE_B, passed: false, checks: [{ name: "token parity", ok: false }, { name: "health", ok: true }] });
  let eps = await endpoints();
  assert.equal(of(eps, NODE_A).weight, REDUCED_WEIGHT);
  assert.equal(of(eps, NODE_B).weight, REDUCED_WEIGHT);
  assert.match((await loadStandings(db, [VERIFIER], NOW, true)).of({ provider: B, signer: NODE_B, model: MODEL, manifest_root: ROOT }).reason!, /latest admission failed \(token parity\)/);
  // Another node of the same provider is judged on its own admission.
  assert.equal((await loadStandings(db, [VERIFIER], NOW, true)).of({ provider: B, signer: addr(99), model: MODEL, manifest_root: ROOT }).weight, 1);

  await report("admission", B, NOW - 1000, { signer: NODE_B, passed: true, checks: [] });
  eps = await endpoints();
  assert.equal(of(eps, NODE_B).weight, 1);
});

test("a provider on probation is routed up to 20 × its stake a day, counted from 00:00 UTC; house and active providers are not capped", async () => {
  await spend(A, 150_000_000);
  await spend(A, 60_000_000, NOW - 86_400_000); // yesterday
  await spend(HOUSE, 900_000_000);
  let eps = await endpoints();
  assert.equal(of(eps, NODE_A).held, undefined, "150 of 200 USDC");
  await spend(A, 50_000_000);
  eps = await endpoints();
  assert.equal(of(eps, NODE_A).held, "probation cap");
  assert.equal(of(eps, NODE_H).held, undefined);
  const st = (await loadStandings(db, [VERIFIER], NOW, true)).of({ provider: A, signer: NODE_A, model: MODEL, manifest_root: ROOT });
  assert.deepEqual(st.probation_cap, { cap_micro: "200000000", spent_today_micro: "200000000" });
  assert.match(st.reason!, /routed 200 of its 200 USDC cap today \(20 × stake\); routing resumes at 00:00 UTC/);
  const r = routeEndpoints(eps, undefined, needs, fees);
  assert.equal(r.dropped["probation cap"], 1);
  // An active provider is past probation.
  await db.prepare("UPDATE chain_providers SET status = 'active' WHERE provider = ?").bind(A).run();
  assert.equal(of(await endpoints(), NODE_A).held, undefined);
});

test("the verifier's own test requests take nothing from a provider's probation cap", async () => {
  await spend(A, 150_000_000);
  await spend(A, 250_000_000, NOW - 1000, VERIFIER);
  const st = (await loadStandings(db, [VERIFIER], NOW, true)).of({ provider: A, signer: NODE_A, model: MODEL, manifest_root: ROOT });
  assert.equal(st.held, null);
  assert.deepEqual(st.probation_cap, { cap_micro: "200000000", spent_today_micro: "150000000" });
  assert.equal(await routedSince(db, A, [VERIFIER], NOW - DAY_MS / 2), 150_000_000n);
  // Each endpoint of a provider on probation carries its cap to the router; the verifier's own requests are not metered.
  assert.equal(of(await endpoints(), NODE_A).probationCapMicro, "200000000");
  assert.equal(of(await endpoints(), NODE_H).probationCapMicro, undefined);
  assert.equal(of(await endpoints(true), NODE_A).probationCapMicro, undefined);
});

test("a provider on probation with no stake gets no routed spend", () => {
  const st = standingOf({ endpoint: null, admission: null, chain: { status: "registered", stakeMicro: "0" }, spentTodayMicro: 0n });
  assert.equal(st.held?.code, "probation_cap");
  assert.match(st.reason!, /no stake on chain/);
});

test("the verifier's own canaries are never held back, so it can see a provider recover", async () => {
  await report("endpoint", A, NOW - 5000, { tier: "metered", flags: ["usage_inflation"] });
  await spend(B, 500_000_000);
  const eps = await endpoints(true);
  assert.equal(of(eps, NODE_A).held, undefined);
  assert.equal(of(eps, NODE_B).held, undefined);
  assert.equal(routeEndpoints(eps, { only: [A], allow_fallbacks: false }, needs, fees).endpoints[0]?.signer, NODE_A);
});

test("a quarter weight gets about a quarter of the draws against an equal endpoint", () => {
  const base = toEndpoint({ signer: NODE_A, model: MODEL, provider: A, name: "a", operator: "independent", manifest_root: ROOT, quantization: "int4", context_length: 32768, max_output: 8192, supports: "{}", price_in: "50000", price_out: "200000", price_cached: "50000", offer_version: 1, status: "probation", routable: 1, reason: null, tier: "signed", score_bps: 5000, capacity: 4, inflight: 0, ttft_p50_ms: null, tps_p50: null, connected: 1, last_seen: NOW, engine: null, gpu_class: null, faults: 0, phase: "ready", phase_since: null, cold_start_ms: null, community: 0 });
  const eps: Endpoint[] = [{ ...base, weight: 1 }, { ...base, signer: NODE_B, weight: REDUCED_WEIGHT }];
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let firstB = 0;
  for (let i = 0; i < 4000; i++) if (weightedOrder(eps, rand)[0]!.signer === NODE_B) firstB++;
  assert.ok(firstB > 600 && firstB < 1000, `${firstB} of 4000`);
});
