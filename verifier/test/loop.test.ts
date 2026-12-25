/** Admission on a schedule, against the in-process gateway: who moves on chain, who does not, and when it is tried again. */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { after, beforeEach, test } from "node:test";

import { Keypair } from "@solana/web3.js";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient } from "../src/api/client";
import { compareOutputs } from "../src/canary/band";
import { CANARY_POOL } from "../src/canary/prompts";
import { checkReferenceSet, cutOutput, storedPrompts, storedReference, type ReferenceSet } from "../src/canary/stored";
import { AdmissionLoop, retryDelay } from "../src/loop";
import { Store } from "../src/store";
import { STUB_MANIFEST, STUB_MODEL, stubGenerate, stubTokenizer } from "./support/stub";
import { keyFor, startTestGateway, type SimProvider, type TestGateway } from "./support/test-gateway";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const tok = stubTokenizer();
const verifierKey = keyFor("loop verifier");
const attestor = Keypair.fromSeed(verifierKey.seed);

const answers = (variant: "honest" | "substitute") => Object.fromEntries(CANARY_POOL.map((p) => [p.id, { content: stubGenerate(variant, p.messages, 96).words.join(" "), reasoning: null, finish_reason: "stop" }]));
// Two modes, as built from real weights: the served one, and another that must not make an honest node fail.
const set: ReferenceSet = { v: 1, model: STUB_MODEL, manifestRoot: STUB_MANIFEST, engine: "stub", generatedAt: "2026-12-25", maxTokens: 96, modes: { thinking: { outputs: Object.fromEntries(CANARY_POOL.map((p) => [p.id, { content: null, reasoning: "the a of to", finish_reason: "length" }])), tools: [] }, plain: { outputs: answers("honest"), tools: [] } } };

let gw: TestGateway | null = null;
let providers: SimProvider[];
let clock: number;

const start = async (...names: ("honest" | "substitute")[]) => {
  await gw?.close();
  providers = names.map((variant) => ({ provider: publicKeyOf(keyFor(`loop ${variant}`)), name: variant, nodeKey: keyFor(`loop ${variant} node`), variant, manifestRoot: STUB_MANIFEST }));
  gw = await startTestGateway({ providers, tokenizer: tok, verifierKeys: [publicKeyOf(verifierKey)] });
  gw.keys.set("key", "verifier-buyer");
  return gw;
};
const loopOn = (g: TestGateway, o: { attestor?: Keypair; store?: Store; auditsPerDay?: number } = { attestor }) =>
  new AdmissionLoop({ gateway: new GatewayClient(g.url, verifierKey), keys: ["key"], store: o.store ?? new Store(), references: () => [set], tokenizer: (m) => (m === STUB_MANIFEST ? Promise.resolve(tok) : undefined), attestor: o.attestor, auditsPerDay: o.auditsPerDay ?? 0, now: () => clock, log: () => undefined });
const admissions = (g: TestGateway) => [...g.reports.values()].filter((r) => r.kind === "admission");

beforeEach(() => {
  clock = Date.now();
});
after(() => gw?.close());

test("stored references: a longer greedy answer cut to the canary's length; the nearer mode judges", async () => {
  assert.equal(storedPrompts(checkReferenceSet(set)).length, CANARY_POOL.length);
  assert.throws(() => checkReferenceSet({ ...set, modes: { plain: { outputs: {}, tools: [] } } }));
  const p = CANARY_POOL.find((x) => stubGenerate("honest", x.messages, 96).words.length > 30)!;
  const cut = cutOutput(tok, set.modes.plain!.outputs[p.id]!, 24);
  assert.equal(tok.count(cut.content!), 24);
  assert.ok(compareOutputs(tok, cut, { content: stubGenerate("honest", p.messages, 24).words.join(" "), reasoning: null, finish_reason: "length" }).exact);
  const source = storedReference(() => set, async () => tok);
  assert.equal(((await source.output(STUB_MANIFEST, p, 48)) as unknown[]).length, 2);
  await assert.rejects(async () => source.output(STUB_MANIFEST, p, 200), /cover 96 tokens/);
});

test("an honest provider moves from Registered to Probation, with its report's hash as the reason; a substitute stays", async () => {
  const g = await start("honest", "substitute");
  const loop = loopOn(g);
  assert.equal(await loop.step(), true, "the second provider is waiting");
  await loop.step();
  const [honest, substitute] = providers.map((p) => g.chain.get(p.provider)!);
  assert.equal(honest!.status, "probation");
  assert.equal(substitute!.status, "registered");
  const report = admissions(g).find((r) => r.kind === "admission" && r.passed)!;
  assert.equal(honest!.reason, createHash("sha256").update(JSON.stringify(report)).digest("hex"));
  assert.ok(admissions(g).some((r) => r.kind === "admission" && !r.passed && r.checks.some((c) => c.name === "canary band" && !c.ok && c.fix)));
  assert.ok([...g.reports.values()].some((r) => r.kind === "endpoint" && r.endpoint.provider === providers[0]!.provider && r.tier === "metered"), "the tier follows the checks");

  const before = admissions(g).length;
  await loop.step();
  assert.equal(admissions(g).length, before, "nothing is run twice");
});

test("a failure is tried again after an hour, then less often, and at once when the node comes back", async () => {
  assert.deepEqual([1, 2, 3, 9].map(retryDelay), [HOUR, 2 * HOUR, 4 * HOUR, DAY]);
  const g = await start("substitute");
  const loop = loopOn(g);
  await loop.step();
  clock += HOUR - 1;
  await loop.step();
  assert.equal(admissions(g).length, 1);
  clock += 2;
  await loop.step();
  assert.equal(admissions(g).length, 2);
  providers[0]!.offline = true;
  await loop.step();
  Object.assign(providers[0]!, { offline: false, variant: "honest" });
  clock += 60_000;
  await loop.step();
  assert.equal(admissions(g).length, 3);
  assert.equal(g.chain.get(providers[0]!.provider)!.status, "probation", "fixed, so admitted");
});

test("a verifier without credits blames nobody: no report, no failure, tried again", async () => {
  const g = await start("honest");
  g.refuse.status = 402;
  const store = new Store();
  const loop = loopOn(g, { attestor, store });
  await loop.step();
  assert.equal(g.reports.size, 0);
  const [s] = AdmissionLoop.statesOf(store);
  assert.equal(s!.fails, 0);
  assert.match(s!.last, /could not buy.*402/);
  assert.equal(store.canaries(s!.provider, STUB_MANIFEST, 0).length, 0);
  g.refuse.status = null;
  clock += HOUR;
  await loop.step();
  assert.equal(g.chain.get(s!.provider)!.status, "probation");
});

test("Probation ends only at 7 days, 1,000 organic requests and 5 buyers; without an attestor nothing moves", async () => {
  const g = await start("honest");
  const who = providers[0]!.provider;
  await loopOn(g, {}).step();
  assert.equal(admissions(g).length, 1, "checks run and are reported");
  assert.equal(g.chain.get(who)!.status, "registered");

  const loop = loopOn(g);
  await loop.step();
  assert.equal(g.chain.get(who)!.status, "probation");
  const at = g.chain.get(who)!.statusAt;
  const tryWith = async (o: { days: number; organicRequests: number; distinctBuyers: number }) => {
    Object.assign(g.chain.get(who)!, { status: "probation", statusAt: clock + HOUR - o.days * DAY, organicRequests: o.organicRequests, distinctBuyers: o.distinctBuyers });
    clock += HOUR;
    await loop.step();
    return g.chain.get(who)!.status;
  };
  assert.ok(at > 0);
  assert.equal(await tryWith({ days: 6.5, organicRequests: 5000, distinctBuyers: 50 }), "probation");
  assert.equal(await tryWith({ days: 8, organicRequests: 999, distinctBuyers: 5 }), "probation");
  assert.equal(await tryWith({ days: 8, organicRequests: 1000, distinctBuyers: 4 }), "probation");
  assert.equal(await tryWith({ days: 8, organicRequests: 1000, distinctBuyers: 5 }), "active");
});

test("each step recounts what the gateway served, and every checked endpoint is reported at least hourly; a provider that bills more than it serves is flagged", async () => {
  const g = await start("honest");
  const loop = loopOn(g);
  await loop.step();
  const who = providers[0]!.provider;
  const endpointReports = () => [...g.reports.values()].filter((r) => r.kind === "endpoint" && r.endpoint.provider === who);
  const before = endpointReports().length;
  await loop.step();
  assert.equal(endpointReports().length, before, "not again within the hour");

  // Real traffic from an ordinary buyer, billed 20% over what was served.
  providers[0]!.inflate = 0.2;
  g.keys.set("buyer-key", "a buyer");
  for (let i = 0; i < 12; i++) {
    const r = await fetch(`${g.url}/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer buyer-key", "content-type": "application/json" }, body: JSON.stringify({ model: STUB_MODEL, messages: CANARY_POOL[i % CANARY_POOL.length]!.messages, max_tokens: 48, temperature: 0 }) });
    assert.equal(r.status, 200);
  }
  clock += HOUR;
  await loop.step();
  const credits = [...g.reports.values()].filter((r) => r.kind === "credit" && r.provider === who);
  assert.equal(credits.length, 12, "every over-billed answer is credited back");
  const last = endpointReports().at(-1)!;
  assert.ok(last.kind === "endpoint" && last.flags.includes("usage_inflation"), "the usage flag is up, so the gateway stops routing to it");
  assert.ok(last.kind === "endpoint" && last.coverage.score && !last.coverage.score.posted && last.scoreBps === null, "a score on this little evidence is not written to the directory");
});

test("a score goes to the directory only once it rests on 20 canaries and 20 organic requests", () => {
  const store = new Store();
  const loop = new AdmissionLoop({ gateway: new GatewayClient("http://127.0.0.1:1", verifierKey), keys: [], store, references: () => [set], tokenizer: () => undefined, now: () => clock });
  const day = Math.floor(clock / DAY);
  const ep = { provider: "P", model: STUB_MODEL, manifestRoot: STUB_MANIFEST, status: "probation" } as Parameters<typeof loop.scoreOf>[0];
  const canary = (i: number) => store.addOutcome(`c${i}`, { epoch: day, provider: "P", manifestRoot: STUB_MANIFEST, kind: "canary", buyer: null, spentMicro: 1000n, ok: true, canaryPass: true, usageOk: true, ttftMs: 500, tps: 30 });
  for (let i = 0; i < 25; i++) canary(i);
  assert.equal(loop.scoreOf(ep)!.posted, false, "no organic traffic yet");
  for (let b = 0; b < 10; b++) for (let i = 0; i < 3; i++) store.addOutcome(`o${b}-${i}`, { epoch: day, provider: "P", manifestRoot: STUB_MANIFEST, kind: "organic", buyer: `buyer${b}`, spentMicro: 100_000n, ok: true, usageOk: true, ttftMs: 500, tps: 30 });
  const s = loop.scoreOf(ep)!;
  assert.equal(s.posted, true);
  assert.equal(s.gate, "probation");
  assert.ok(s.bps > 0 && s.bps <= 5000, `${s.bps}: G is 0.5 on probation`);
  assert.equal(loop.scoreOf({ ...ep, status: "active" })!.gate, "ok");
});
