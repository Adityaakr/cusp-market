import { strict as assert } from "node:assert";
import { after, before, test } from "node:test";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient, ReferenceEngine } from "../src/api/client";
import { cachedReference } from "../src/canary/runner";
import { epochSecret, inSample, samplePoint, secretCommitment } from "../src/difr/sample";
import { reproducibleSampler, scoreItemFor, type DifrScorer, type ScoreItem, type ScoredItem } from "../src/difr/scorer";
import { decideDifr, DEFAULT_DIFR_POLICY, deploymentKey, fitCalibration, holdoutFalseFail, summarize, type MarginSummary } from "../src/difr/stats";
import { dayEpoch } from "../src/leaves";
import { Store } from "../src/store";
import { Verifier, type EndpointInfo } from "../src/verifier";
import { driftWord, STUB_MANIFEST, STUB_WORDS, STUB_MODEL, stubGenerate, stubTokenizer, type Variant } from "./support/stub";
import { keyFor, OFFER, startReference, startTestGateway, type SimProvider, type TestGateway } from "./support/test-gateway";

const tok = stubTokenizer();

test("sample: secret per day, committed ahead, about 2% of requests, unpredictable without the secret", () => {
  const master = new Uint8Array(32).fill(7);
  const s1 = epochSecret(master, 20000);
  const s2 = epochSecret(master, 20001);
  assert.notDeepEqual(s1, s2);
  assert.equal(secretCommitment(s1), secretCommitment(epochSecret(master, 20000)));
  let hits = 0;
  for (let i = 0; i < 20000; i++) if (inSample(s1, `req-${i}`)) hits++;
  assert.ok(hits > 300 && hits < 500, `hits ${hits}`);
  const p = samplePoint(s1, "req-1");
  assert.ok(p >= 0 && p < 1);
  assert.notEqual(samplePoint(s2, "req-1"), p);
});

/**
 * A stand-in for verifier/difr's reference on the stub model: the honest word at each position has margin 0, the
 * word drifty hardware flips to is a near tie (0.3 logits), anything else is far behind (2.5). The real statistic is
 * tested in verifier/difr/tests on synthetic logits; this checks the plumbing and the decision.
 */
class StubScorer implements DifrScorer {
  readonly prompts = new Map<string, unknown>();
  calls = 0;
  remember(messages: unknown) {
    this.prompts.set(tok.promptIds(messages as never).join(","), messages);
  }
  health() {
    return Promise.resolve({ engine: "stub" });
  }
  score(items: ScoreItem[]): Promise<ScoredItem[]> {
    this.calls += items.length;
    return Promise.resolve(
      items.map((it) => {
        const messages = this.prompts.get(it.prompt_token_ids.join(","));
        assert.ok(messages, "scored prompt was rendered with the pinned template");
        const honest = tok.encode(stubGenerate("honest", messages, 4096).words.join(" "));
        const margins = it.output_token_ids.map((id, i) => (id === honest[i] ? 0 : id === tok.encode(driftWord(i))[0] ? 0.3 : 2.5));
        return { margins, exact: margins.map((m) => m === 0), probs: margins.map(() => 0.5) };
      }),
    );
  }
}

function summaries(variant: Variant, prompts: unknown[], scorer: StubScorer): Promise<MarginSummary[]> {
  return Promise.all(
    prompts.map(async (messages) => {
      scorer.remember(messages);
      const out = stubGenerate(variant, messages, 96);
      const [s] = await scorer.score([{ prompt_token_ids: tok.promptIds(messages as never), output_token_ids: tok.encode(out.words.join(" ")), temperature: 0.7, top_k: null, top_p: null, seed: 1 }]);
      return summarize(s!.margins, s!.exact, DEFAULT_DIFR_POLICY.clip);
    }),
  );
}

/** Distinct prompts inside the stub vocabulary, so their token ids identify them (canary prompts are mostly unknown words). */
const pool = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const k = from + i;
    const words = [0, 1, 2, 3, 4, 5].map((j) => STUB_WORDS[Math.floor(k / STUB_WORDS.length ** j) % STUB_WORDS.length]!);
    return [{ role: "user", content: words.join(" ") }];
  });

test("stats: calibration on honest hardware holds out within the false-fail target; quantized and substituted fail", async () => {
  const sc = new StubScorer();
  const cal = fitCalibration("k", [...(await summaries("honest", pool(0, 100), sc)), ...(await summaries("drifty", pool(100, 100), sc))], DEFAULT_DIFR_POLICY.clip, { engine: "stub" });
  assert.equal(cal.requests, 200);
  const holdout = [...(await summaries("drifty", pool(200, 200), sc)), ...(await summaries("honest", pool(400, 200), sc))];
  const ff = holdoutFalseFail(cal, holdout);
  assert.equal(ff.windows, 20);
  assert.equal(ff.failed, 0, JSON.stringify(ff));
  const q = decideDifr(cal, await summaries("quantized", pool(600, 20), sc));
  const s = decideDifr(cal, await summaries("substitute", pool(620, 20), sc));
  assert.equal(q.verdict, "fail", JSON.stringify(q));
  assert.equal(s.verdict, "fail");
  assert.ok(s.z! > q.z!);
  assert.equal(decideDifr(null, holdout).verdict, "uncalibrated");
  assert.equal(decideDifr(cal, holdout.slice(0, 5)).verdict, "insufficient");
});

test("stats: clipping bounds a tokenization mismatch; filtered tokens count at the clip", () => {
  const s = summarize([0, 0, 1e9, null, 0.5], [true, true, false, false, false], 5);
  assert.equal(s.sum, 10.5);
  assert.equal(s.outside, 1);
  assert.equal(deploymentKey("aa", "bf16", "vllm", "0.11.2", "nvidia-l40s"), "aa|16bit|vllm|0.11|nvidia-l40s");
  assert.equal(deploymentKey("aa", "AWQ", "vllm", "0.11.2", "nvidia-l40s"), "aa|4bit|vllm|0.11|nvidia-l40s");
  assert.equal(deploymentKey("aa", "fp8", "vllm", null, null), "aa|fp8|vllm|unknown|unknown");
});

let gw: TestGateway;
let ref: { url: string; close(): Promise<void> };
const providers: SimProvider[] = (["honest", "drifty", "quantized"] as const).map((v) => ({ provider: publicKeyOf(keyFor(`difr ${v}`)), name: v, nodeKey: keyFor(`difr ${v} node`), variant: v, manifestRoot: STUB_MANIFEST }));
const info = (p: SimProvider): EndpointInfo => ({ provider: p.provider, model: STUB_MODEL, manifestRoot: p.manifestRoot, signer: publicKeyOf(p.nodeKey), supports: { tools: false, json: false, reasoning: false }, offer: OFFER, capacity: 2, connected: true, status: "active" });

before(async () => {
  gw = await startTestGateway({ providers, tokenizer: tok, verifierKeys: [publicKeyOf(keyFor("difr verifier"))] });
  ref = await startReference(tok);
});
after(async () => {
  await gw.close();
  await ref.close();
});

test("V2 path: a quantized provider passes canaries but not re-scoring; honest and drifting hardware reach re-executed", async () => {
  const sc = new StubScorer();
  const store = new Store();
  const keys = ["difr-key-a", "difr-key-b"];
  keys.forEach((k, i) => gw.keys.set(k, `difr-verifier-${i}`));
  const client = new GatewayClient(gw.url, keyFor("difr verifier"));
  const v = new Verifier({
    gateway: client,
    keys,
    store,
    reference: cachedReference(store, { [STUB_MANIFEST]: new ReferenceEngine(ref.url, "stub") }),
    tokenizer: (m) => (m === STUB_MANIFEST ? Promise.resolve(tok) : undefined),
    listedManifests: () => [STUB_MANIFEST],
    difr: { scorer: sc, master: new Uint8Array(32).fill(3), rate: 1 },
  });
  // Calibrate the class the test gateway's receipts name: honest and drifting hardware, 200 requests.
  const key = deploymentKey(STUB_MANIFEST, "int4", "llama.cpp", "stub", "test");
  store.putCalibration(fitCalibration(key, [...(await summaries("honest", pool(0, 100), sc)), ...(await summaries("drifty", pool(100, 100), sc))], DEFAULT_DIFR_POLICY.clip, { engine: "stub" }));

  for (const p of providers) for (let i = 0; i < 24; i++) await v.canary(info(p), "audit");
  for (let i = 0; i < 20; i++) gw.keys.set(`difr-org-${i}`, `difr-buyer-${i}`);
  for (let i = 0; i < 90; i++) {
    const messages = pool(1000 + i, 1)[0]!;
    sc.remember(messages);
    await client.chat(`difr-org-${i % 20}`, { model: STUB_MODEL, messages, max_tokens: 96, temperature: 0.7, provider: { only: [providers[i % 3]!.provider] } });
  }
  await v.ingestFeed();
  assert.ok(sc.calls >= 90, `rescored ${sc.calls}`);

  const d = Object.fromEntries(providers.map((p) => [p.name, v.verdict(info(p))]));
  assert.equal(d.honest!.tier, "re-executed", JSON.stringify(d.honest!.difr));
  assert.equal(d.drifty!.tier, "re-executed", JSON.stringify(d.drifty!.difr));
  assert.equal(d.quantized!.band.verdict, "pass", "the quantized provider passes canaries");
  assert.equal(d.quantized!.tier, "audited");
  assert.ok(d.quantized!.flags.includes("difr_band"), JSON.stringify(d.quantized!.difr));
  assert.ok(store.reports("incident").some((r) => r.kind === "incident" && r.code === "difr_band" && r.endpoint.provider === providers[2]!.provider));
  assert.ok(store.reports("audit").some((r) => r.kind === "audit" && r.method === "token-difr"));

  // The day's sample is checkable afterwards: the revealed secret reproduces the commitment.
  const today = dayEpoch(Date.now());
  const c = v.difrCommitment(today - 1);
  assert.ok(c.secret && secretCommitment(Uint8Array.from(Buffer.from(c.secret, "hex"))) === c.commitment);
  assert.equal(v.difrCommitment(today).secret, undefined, "today's secret stays secret");
  v.queueSampleDisclosures();
  v.queueSampleDisclosures();
  const disclosed = store.reports("sample");
  assert.equal(disclosed.length, 2);
  assert.ok(disclosed.every((r) => r.kind === "sample" && (r.epoch === today + 1 ? r.secret === null : r.secret === c.secret)));
});

test("scoring: vLLM requests keep their seed; llama.cpp and MLX requests are scored seedless, at any temperature", () => {
  const tok = stubTokenizer();
  const base = { request: { messages: [{ role: "user" as const, content: STUB_WORDS.slice(0, 3).join(" ") }], tools: null }, response: { content: STUB_WORDS.slice(3, 8).join(" ") } };
  const receipt = (engine: string, temperature: number, seed: number | null) => ({ engine, sampling: { temperature, top_k: null, top_p: null, seed } }) as never;
  const vllm = scoreItemFor(tok, base.request, base.response as never, receipt("vllm", 0.7, 42));
  assert.ok(vllm.ok && vllm.item.seed === 42);
  assert.deepEqual(scoreItemFor(tok, base.request, base.response as never, receipt("vllm", 0.7, null)), { ok: false, reason: "sampled without a seed" });
  for (const engine of ["llama.cpp", "mlx"]) {
    const r = scoreItemFor(tok, base.request, base.response as never, receipt(engine, 0.7, 42));
    assert.ok(r.ok && r.item.seed === null && r.item.temperature === 0.7, engine);
    assert.ok(scoreItemFor(tok, base.request, base.response as never, receipt(engine, 0.7, null)).ok);
  }
  assert.equal(reproducibleSampler("vllm"), true);
  assert.equal(reproducibleSampler("llama.cpp"), false);
});
