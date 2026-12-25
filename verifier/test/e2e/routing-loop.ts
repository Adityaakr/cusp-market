/**
 * A1 against the real gateway: `api/` under `wrangler dev` (Workers runtime, Durable Objects, local D1), three providers
 * connected over the node protocol on stub models (honest, a substitute serving another model under the listed
 * manifest, and an honest one on probation with almost no stake), and the cusp-verifier Worker's own loop
 * (src/loop.ts) posting its reports to the gateway with a key in VERIFIER_KEYS. Nobody steps in by hand:
 *
 *   - the substitute fails admission, the verifier reports its failing canary band, and the gateway stops routing
 *     ordinary buyers to it, with the reason on its endpoint and in the 503 of a buyer who names it;
 *   - the verifier's own canaries still reach it;
 *   - the provider on probation is never billed more than 20 × its stake today, even in bursts;
 *   - the honest provider keeps every request.
 *
 *   npm ci --prefix api && npx tsx test/e2e/routing-loop.ts       (run inside verifier/)
 *   CUSP_A1_OUT=/path/result.json                                  where to write the evidence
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

import { GatewayClient } from "../../src/api/client";
import { CANARY_POOL } from "../../src/canary/prompts";
import type { ReferenceSet } from "../../src/canary/stored";
import { AdmissionLoop } from "../../src/loop";
import { Store } from "../../src/store";
import { stubGenerate, stubTokenizer, type Variant } from "../support/stub";
import { startStubNode } from "./stub-node";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../api");
const PORT = Number(process.env.CUSP_A1_PORT ?? 18798);
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = "qwen/qwen3-8b";
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";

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

/** An account with an API key, from a wallet sign-in; the account id is the wallet. */
async function signIn(w: Ed25519Seed): Promise<string> {
  const wallet = publicKeyOf(w);
  const ch = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet }) })).json()) as { message: string };
  const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), w.seed));
  const s = (await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) })).json()) as { session: string };
  const k = (await (await fetch(`${BASE}/v1/keys`, { method: "POST", headers: { authorization: `Bearer ${s.session}` }, body: JSON.stringify({ name: "buyer" }) })).json()) as { key: string };
  const me = (await (await fetch(`${BASE}/v1/account`, { headers: { authorization: `Bearer ${k.key}` } })).json()) as { account: string };
  assert.equal(me.account, wallet, "the account is the wallet");
  return k.key;
}

const chat = (key: string, body: Record<string, unknown>) =>
  fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model: MODEL, max_tokens: 32, temperature: 0, ...body }) });

async function main() {
  const out: Record<string, unknown> = { startedAt: new Date().toISOString(), what: "A1: verifier results and the probation cap steer routing, api/ under wrangler dev, stub models" };
  const persist = mkdtempSync(join(tmpdir(), "cusp-a1-"));
  const tok = stubTokenizer();
  const roles: { name: string; variant: Variant; status: string; operator: string }[] = [
    { name: "honest", variant: "honest", status: "active", operator: "independent" },
    { name: "substitute", variant: "substitute", status: "probation", operator: "independent" },
    { name: "newcomer", variant: "honest", status: "probation", operator: "independent" },
  ];
  const keys = roles.map((r) => ({ ...r, provider: seed(`provider ${r.name}`), node: seed(`node ${r.name}`) }));
  const nameOf = (provider: string) => keys.find((k) => publicKeyOf(k.provider) === provider)?.name ?? provider;
  const offer = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 };
  const house = keys.map((k) => ({ provider: publicKeyOf(k.provider), name: k.name, operator: k.operator, status: k.status, signers: [publicKeyOf(k.node)], offers: { [MODEL]: offer } }));
  const verifierKey = seed("verifier");
  const [verifierWallet, buyerWallet] = [seed("verifier buyer"), seed("buyer")];

  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);
  // The newcomer as the chain sync would store it: on probation, with a stake of 5 micro-USDC, so 100 micro-USDC a day.
  const sql = `INSERT INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES ('${publicKeyOf(keys[2]!.provider)}', 'newcomer', 'probation', '5', '[]', '{}', 1)`;
  const ins = spawnSync("npx", ["wrangler", "d1", "execute", "cusp-api", "--local", "--persist-to", persist, "--command", sql], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (ins.status !== 0) throw new Error(`chain row failed: ${ins.stderr || ins.stdout}`);
  const vars = {
    STARTER_CREDIT_MICRO: "2000000",
    GATEWAY_KEY: hex(seed("gateway").seed),
    SESSION_SECRET: hex(seed("session").seed),
    ADMIN_TOKEN: "a1-admin",
    HOUSE_PROVIDERS: JSON.stringify(house),
    VERIFIER_KEYS: publicKeyOf(verifierKey),
    VERIFIER_ACCOUNTS: publicKeyOf(verifierWallet),
  };
  const dev: ChildProcess = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let devLog = "";
  dev.stdout?.on("data", (d) => (devLog += d));
  dev.stderr?.on("data", (d) => (devLog += d));
  const nodes: { close(): void }[] = [];
  try {
    await waitFor(`${BASE}/`, 90_000);
    for (const k of keys) nodes.push(startStubNode({ gateway: BASE.replace("http", "ws"), key: k.node, provider: publicKeyOf(k.provider), model: MODEL, manifestRoot: QWEN8B_Q4, variant: k.variant, tokenizer: tok }));
    await Promise.all(nodes.map((n) => (n as ReturnType<typeof startStubNode>).welcomed));
    const verifierBuyer = await signIn(verifierWallet);
    const buyer = await signIn(buyerWallet);

    // References as the Worker stores them: greedy answers of the pinned weights, here the honest stub model.
    const answers = Object.fromEntries(CANARY_POOL.map((p) => [p.id, { content: stubGenerate("honest", p.messages, 96).words.join(" "), reasoning: null, finish_reason: "stop" }]));
    const set: ReferenceSet = { v: 1, model: MODEL, manifestRoot: QWEN8B_Q4, engine: "stub", generatedAt: new Date().toISOString(), maxTokens: 96, modes: { plain: { outputs: answers, tools: [] } } };
    const store = new Store(join(persist, "verifier.sqlite"));
    const log: string[] = [];
    const loop = new AdmissionLoop({ gateway: new GatewayClient(BASE, verifierKey), keys: [verifierBuyer], store, references: () => [set], tokenizer: (m) => (m === QWEN8B_Q4 ? Promise.resolve(tok) : undefined), auditsPerDay: 0, log: (s) => log.push(s) });
    // Three steps: one admission each, as the Worker's alarm runs them back to back.
    for (let i = 0; i < 4 && (await loop.step()); i++);
    await loop.step();
    out.loopLog = log;
    // The gateway caches standings for 15 s per isolate, and the loop's own reads filled that cache before it reported.
    await new Promise((r) => setTimeout(r, 16_000));
    out.admissions = AdmissionLoop.statesOf(store).map((s) => ({ provider: nameOf(s.provider), last: s.last }));

    const eps = (await (await fetch(`${BASE}/v1/models/${MODEL}/endpoints`)).json()) as { data: { provider: string; routable: boolean; reason: string | null; tier: string; routing: { weight: number; held: string | null; verifier: unknown } }[] };
    const view = Object.fromEntries(eps.data.map((e) => [nameOf(e.provider), { routable: e.routable, reason: e.reason, tier: e.tier, routing: e.routing }]));
    out.endpointsAfterChecks = view;
    assert.equal(view.substitute!.routable, false, "the substitute is out of routing");
    assert.equal(view.substitute!.routing.held, "failed_verification");
    assert.match(view.substitute!.reason ?? "", /test prompts fell outside the reference band/);
    assert.equal(view.honest!.routable, true);
    assert.equal(view.honest!.routing.weight, 1);

    // An ordinary buyer who names the substitute is told why; the verifier's canary still gets through.
    const named = await chat(buyer, { messages: [{ role: "user", content: "Name a colour." }], provider: { only: [publicKeyOf(keys[1]!.provider)], allow_fallbacks: false } });
    const namedBody = await named.text();
    out.buyerNamesSubstitute = { status: named.status, body: namedBody.slice(0, 600) };
    assert.equal(named.status, 503);
    assert.match(namedBody, /failed verification/);
    const canary = await chat(verifierBuyer, { messages: [{ role: "user", content: "Name a colour." }], provider: { only: [publicKeyOf(keys[1]!.provider)], allow_fallbacks: false } });
    out.verifierCanaryToSubstitute = { status: canary.status, provider: nameOf(canary.headers.get("cusp-provider") ?? "") };
    assert.equal(canary.status, 200);
    await canary.text();

    // Ordinary traffic never reaches the substitute.
    const served: Record<string, number> = {};
    for (let i = 0; i < 12; i++) {
      const r = await chat(buyer, { messages: [{ role: "user", content: `Say something short about the number ${i}.` }] });
      const who = r.status === 200 ? nameOf(r.headers.get("cusp-provider") ?? "") : `HTTP ${r.status}`;
      served[who] = (served[who] ?? 0) + 1;
      await r.text();
    }
    out.servedToBuyer = served;
    assert.equal(served.substitute ?? 0, 0, "no ordinary request reached the substitute");
    // Bursts at the newcomer until its probation cap (100 micro-USDC today) refuses one: together they never pass it.
    let refusal = "";
    for (let burst = 0; burst < 15 && !refusal; burst++) {
      const rs = await Promise.all([0, 1, 2, 3].map((i) => chat(buyer, { messages: [{ role: "user", content: `Burst ${burst}, line ${i}.` }], provider: { only: [publicKeyOf(keys[2]!.provider)], allow_fallbacks: false } })));
      for (const r of rs) {
        const body = await r.text();
        if (r.status !== 200) refusal ||= body;
      }
    }
    out.newcomerRefusal = refusal.slice(0, 400);
    assert.match(refusal, /probation/);
    // The standing is cached for 15 s per isolate: read the newcomer's view after that.
    await new Promise((r) => setTimeout(r, 16_000));
    const after = (await (await fetch(`${BASE}/v1/providers/${publicKeyOf(keys[2]!.provider)}`)).json()) as { endpoints: { routing: { probation_cap: { cap_micro: string; spent_today_micro: string } } }[] };
    out.newcomerAfterTraffic = after.endpoints[0];
    const cap = after.endpoints[0]!.routing.probation_cap;
    assert.equal(cap.cap_micro, "100");
    assert.ok(Number(cap.spent_today_micro) <= 100 && Number(cap.spent_today_micro) >= 80, `billed ${cap.spent_today_micro} of 100`);
    const more: Record<string, number> = {};
    for (let i = 0; i < 12; i++) {
      const r = await chat(buyer, { messages: [{ role: "user", content: `Another short line, ${i}.` }] });
      const who = r.status === 200 ? nameOf(r.headers.get("cusp-provider") ?? "") : `HTTP ${r.status}`;
      more[who] = (more[who] ?? 0) + 1;
      await r.text();
    }
    out.servedAfterCap = more;
    // A last short answer may still fit under the cap; every request is answered either way.
    assert.ok((more.honest ?? 0) >= 10 && Object.keys(more).every((k) => k === "honest" || k === "newcomer"), JSON.stringify(more));
    out.ok = true;
    console.log(JSON.stringify(out, null, 2));
  } catch (e) {
    out.ok = false;
    out.error = String((e as Error).stack ?? e);
    out.devLogTail = devLog.slice(-4000);
    console.error(JSON.stringify(out, null, 2));
    throw e;
  } finally {
    for (const n of nodes) n.close();
    dev.kill("SIGINT");
    out.finishedAt = new Date().toISOString();
    if (process.env.CUSP_A1_OUT) writeFileSync(process.env.CUSP_A1_OUT, JSON.stringify(out, null, 2));
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
