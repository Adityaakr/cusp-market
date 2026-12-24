/**
 * V1 against the real gateway: `api/` under `wrangler dev` (Workers runtime, Durable Objects, local D1), four
 * providers connected over the node protocol (honest, drifting, 3% usage padding, substitute; stub models, no
 * weights), and the verifier buying admission and audit canaries with ordinary API keys from three wallet accounts.
 *
 *   npm ci --prefix api && npx tsx test/e2e/api-canaries.ts      (run inside verifier/)
 *   CUSP_V1_OUT=/path/result.json                                where to write the evidence
 *
 * The api does not serve the verifier routes yet (`/v1/verifier/*`, spec section 6), so reports are collected from
 * the verifier's store into the evidence file instead of being posted.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";

import { encodeBase58 } from "@cusp/sdk/base58";
import { publicKeyOf, type Ed25519Seed } from "@cusp/sdk/receipt-v1";

import { GatewayClient, ReferenceEngine } from "../../src/api/client";
import { endpointsFromApi } from "../../src/api/directory";
import { runAdmission } from "../../src/admission/suite";
import { cachedReference } from "../../src/canary/runner";
import { Store } from "../../src/store";
import { Verifier } from "../../src/verifier";
import { stubTokenizer, type Variant } from "../support/stub";
import { startReference } from "../support/test-gateway";
import { startStubNode } from "./stub-node";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../api");
const PORT = Number(process.env.CUSP_V1_PORT ?? 18797);
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = "qwen/qwen3-8b";
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const AUDIT_CANARIES = Number(process.env.CUSP_V1_CANARIES ?? 30);

const seed = (s: string): Ed25519Seed => ({ seed: new Uint8Array(createHash("sha256").update(`${s}:${process.pid}:${Date.now()}`).digest()) });
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

async function waitFor(url: string, ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function signIn(): Promise<string> {
  const w = seed("wallet");
  const wallet = publicKeyOf(w);
  const ch = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet }) })).json()) as { message: string };
  const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), w.seed));
  const s = (await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) })).json()) as { session: string };
  const k = (await (await fetch(`${BASE}/v1/keys`, { method: "POST", headers: { authorization: `Bearer ${s.session}` }, body: JSON.stringify({ name: "buyer" }) })).json()) as { key: string };
  return k.key;
}

async function main() {
  const out: Record<string, unknown> = { startedAt: new Date().toISOString(), what: "V1: admission, canaries and recount against api/ under wrangler dev, stub models" };
  const persist = mkdtempSync(join(tmpdir(), "cusp-v1-"));
  const tok = stubTokenizer();
  const roles: { name: string; variant: Variant; inflate?: number; status: string }[] = [
    { name: "honest", variant: "honest", status: "active" },
    { name: "drifty", variant: "drifty", status: "probation" },
    { name: "inflater", variant: "honest", inflate: 0.03, status: "probation" },
    { name: "substitute", variant: "substitute", status: "probation" },
  ];
  const keys = roles.map((r) => ({ ...r, provider: seed(`provider ${r.name}`), node: seed(`node ${r.name}`) }));
  const offer = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 };
  const house = keys.map((k) => ({ provider: publicKeyOf(k.provider), name: k.name, operator: k.name === "honest" ? "cusp" : "independent", status: k.status, signers: [publicKeyOf(k.node)], offers: { [MODEL]: offer } }));
  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);
  const vars = { STARTER_CREDIT_MICRO: "2000000", GATEWAY_KEY: hex(seed("gateway").seed), SESSION_SECRET: hex(seed("session").seed), ADMIN_TOKEN: "v1-admin", HOUSE_PROVIDERS: JSON.stringify(house) };
  const dev: ChildProcess = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let devLog = "";
  dev.stdout?.on("data", (d) => (devLog += d));
  dev.stderr?.on("data", (d) => (devLog += d));
  const ref = await startReference(tok);
  const nodes: { close(): void }[] = [];
  try {
    await waitFor(`${BASE}/`, 90_000);
    for (const k of keys) nodes.push(startStubNode({ gateway: BASE.replace("http", "ws"), key: k.node, provider: publicKeyOf(k.provider), model: MODEL, manifestRoot: QWEN8B_Q4, variant: k.variant, inflate: k.inflate, tokenizer: tok }));
    const statuses = await Promise.all(nodes.map((n) => (n as ReturnType<typeof startStubNode>).welcomed));
    out.nodes = Object.fromEntries(keys.map((k, i) => [k.name, statuses[i]]));
    const buyerKeys = [await signIn(), await signIn(), await signIn()];

    const gateway = new GatewayClient(BASE);
    const store = new Store(join(persist, "verifier.sqlite"));
    const v = new Verifier({
      gateway,
      keys: buyerKeys,
      store,
      reference: cachedReference(store, { [QWEN8B_Q4]: new ReferenceEngine(ref.url, "stub") }),
      tokenizer: (m) => (m === QWEN8B_Q4 ? Promise.resolve(tok) : undefined),
      listedManifests: (model) => (model === MODEL ? [QWEN8B_Q4] : []),
    });
    const eps = (await endpointsFromApi(gateway, MODEL)).filter((e) => e.connected);
    assert.equal(eps.length, 4, `expected 4 connected endpoints, got ${eps.length}`);
    const nameOf = (provider: string) => keys.find((k) => publicKeyOf(k.provider) === provider)!.name;

    const admission: Record<string, unknown> = {};
    for (const e of eps) {
      const a = await runAdmission(v, gateway, buyerKeys, { ...e, supports: { tools: false, json: false, reasoning: false } }, [QWEN8B_Q4], { canaries: 12 });
      admission[nameOf(e.provider)] = { passed: a.passed, failed: a.checks.filter((c) => !c.ok) };
    }
    out.admission = admission;

    for (const e of eps) for (let i = 0; i < AUDIT_CANARIES; i++) await v.canary(e, "audit");
    const verdicts = Object.fromEntries(eps.map((e) => [nameOf(e.provider), v.verdict(e)]));
    out.verdicts = Object.fromEntries(Object.entries(verdicts).map(([k, x]) => [k, { tier: x.tier, flags: x.flags, band: x.band, usage: x.usage }]));
    const reports = store.reports();
    const credits = reports.filter((r) => r.kind === "credit");
    out.credits = { count: credits.length, providers: [...new Set(credits.map((c) => nameOf((c as { provider: string }).provider)))], buyerMicroTotal: credits.reduce((a, c) => a + BigInt((c as { buyerMicro: string }).buyerMicro), 0n).toString(), sample: credits.slice(0, 3) };
    out.incidents = reports.filter((r) => r.kind === "incident");

    assert.equal((admission.honest as { passed: boolean }).passed, true);
    assert.equal((admission.substitute as { passed: boolean }).passed, false);
    assert.equal(verdicts.honest!.tier, "audited");
    assert.equal(verdicts.drifty!.tier, "audited");
    assert.ok(verdicts.inflater!.flags.includes("usage_inflation"));
    assert.equal(verdicts.substitute!.band.verdict, "fail");
    assert.deepEqual((out.credits as { providers: string[] }).providers, ["inflater"]);
    out.ok = true;
    console.log(JSON.stringify({ admission, verdicts: out.verdicts, credits: out.credits }, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
  } catch (e) {
    out.ok = false;
    out.error = String((e as Error).stack ?? e);
    out.devLogTail = devLog.slice(-4000);
    throw e;
  } finally {
    for (const n of nodes) n.close();
    await ref.close();
    dev.kill("SIGINT");
    out.finishedAt = new Date().toISOString();
    if (process.env.CUSP_V1_OUT) writeFileSync(process.env.CUSP_V1_OUT, JSON.stringify(out, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
