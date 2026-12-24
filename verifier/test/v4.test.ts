import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";

import { gitBlobId, HubClient } from "@cusp/gateway/src/registry/hub";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient } from "../src/api/client";
import { checkClaim, evidenceBytes, evidenceHash } from "../src/claims/claim";
import { usageDay } from "../src/claims/usage";
import { dayEpoch } from "../src/leaves";
import { fromHex, verifyProof } from "../src/merkle";
import { providerCost } from "../src/pricing";
import { Store } from "../src/store";
import { Verifier } from "../src/verifier";
import { STUB_MANIFEST, STUB_MODEL, STUB_WORDS, stubTokenizer } from "./support/stub";
import { keyFor, startTestGateway, type TestGateway } from "./support/test-gateway";

const PAYOUT = "2BZC2geMwfhaRTVG2foMbDvj4SG2nuGyPvauFDbVrwE1";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const weights = [
  { path: "model-00001.safetensors", sha256: sha("w1"), size: 10 },
  { path: "model-00002.safetensors", sha256: sha("w2"), size: 10 },
];
const manifest = { repo: "dev/model-8b", manifestRoot: "cc".repeat(32), weights };

/** A Hugging Face stand-in: one repo at one commit, with optional cusp.json bytes and weight shards. */
function fakeHub(files: { claim?: string; shards?: typeof weights }) {
  const commit = "c0ffee".padEnd(40, "0");
  const claimBytes = files.claim === undefined ? null : new TextEncoder().encode(files.claim);
  const tree = [
    ...(claimBytes ? [{ type: "file", path: "cusp.json", oid: gitBlobId(claimBytes), size: claimBytes.length }] : []),
    ...(files.shards ?? weights).map((w) => ({ type: "file", path: w.path, oid: sha(`ptr ${w.path}`).slice(0, 40), size: 100, lfs: { oid: w.sha256, size: w.size } })),
  ];
  const fetchImpl = (url: string) => {
    const u = new URL(url);
    if (u.pathname === `/api/models/${manifest.repo}/revision/main`) return Promise.resolve(Response.json({ id: manifest.repo, sha: commit }));
    if (u.pathname === `/api/models/${manifest.repo}/tree/${commit}`) return Promise.resolve(Response.json(tree));
    if (u.pathname === `/${manifest.repo}/resolve/${commit}/cusp.json` && claimBytes) return Promise.resolve(new Response(claimBytes));
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
  return new HubClient(fetchImpl as never, "https://hub.invalid");
}

const entry = { manifestRoot: manifest.manifestRoot, hfRepo: manifest.repo };

test("claim: cusp.json in the repo holding the registered weights gives evidence with a stable hash", async () => {
  const r = await checkClaim(fakeHub({ claim: JSON.stringify({ schema: "cusp.claim/1", payout: PAYOUT, royalty_bps: 250 }) }), entry, manifest, { maxRoyaltyBps: 1000, now: () => 1 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.evidence.claim.payout, PAYOUT);
  assert.equal(r.evidence.claim.royaltyBps, 250);
  assert.equal(r.evidence.weightsMatched, 2);
  assert.equal(r.evidenceHash, evidenceHash(r.evidence));
  assert.equal(r.evidenceHash, createHash("sha256").update(evidenceBytes({ ...r.evidence })).digest("hex"));
});

test("claim: refused without cusp.json, with a bad one, above the royalty ceiling, or when the weights moved", async () => {
  const no = await checkClaim(fakeHub({}), entry, manifest, { maxRoyaltyBps: 1000 });
  assert.ok(!no.ok && /no cusp.json/.test(no.reason));
  const bad = await checkClaim(fakeHub({ claim: JSON.stringify({ schema: "cusp.claim/1", payout: "not-a-key" }) }), entry, manifest, { maxRoyaltyBps: 1000 });
  assert.ok(!bad.ok && /payout/.test(bad.reason));
  const high = await checkClaim(fakeHub({ claim: JSON.stringify({ schema: "cusp.claim/1", payout: PAYOUT, royalty_bps: 1500 }) }), entry, manifest, { maxRoyaltyBps: 1000 });
  assert.ok(!high.ok && /ceiling/.test(high.reason));
  const moved = await checkClaim(fakeHub({ claim: JSON.stringify({ schema: "cusp.claim/1", payout: PAYOUT }), shards: [weights[0]!, { ...weights[1]!, sha256: sha("other") }] }), entry, manifest, { maxRoyaltyBps: 1000 });
  assert.ok(!moved.ok && /1\/2 shards/.test(moved.reason));
  const elsewhere = await checkClaim(fakeHub({ claim: "{}" }), { ...entry, hfRepo: "copycat/model-8b" }, manifest, { maxRoyaltyBps: 1000 });
  assert.ok(!elsewhere.ok && /entry names copycat/.test(elsewhere.reason));
});

let gw: TestGateway;
before(async () => {
  gw = await startTestGateway({ providers: [{ provider: publicKeyOf(keyFor("v4 p")), name: "p", nodeKey: keyFor("v4 node"), variant: "honest", manifestRoot: STUB_MANIFEST }], tokenizer: stubTokenizer(), verifierKeys: [publicKeyOf(keyFor("v4 verifier"))] });
});
after(() => gw.close());

test("usage root: the developer's leaf is exactly the 1% share of independent-buyer spend, canaries excluded", async () => {
  const client = new GatewayClient(gw.url, keyFor("v4 verifier"));
  gw.keys.set("v4-canary", "verifier-account");
  for (let i = 0; i < 12; i++) gw.keys.set(`v4-buyer-${i}`, `independent-${i}`);
  const prompt = (i: number) => [{ role: "user", content: [0, 1, 2, 3].map((j) => STUB_WORDS[(i * 7 + j * 3) % STUB_WORDS.length]).join(" ") }];
  for (let i = 0; i < 36; i++) await client.chat(`v4-buyer-${i % 12}`, { model: STUB_MODEL, messages: prompt(i), max_tokens: 64, temperature: 0.5 });
  for (let i = 0; i < 6; i++) await client.chat("v4-canary", { model: STUB_MODEL, messages: prompt(100 + i), max_tokens: 64, temperature: 0 });
  const records = (await client.feed("", 500)).records;
  const epoch = dayEpoch(Date.now());
  // The feed carries sha256 of the account, as the api does.
  const day = usageDay(records, epoch, { excludeBuyers: new Set([sha("verifier-account")]) });
  assert.equal(day.entries.length, 1);
  const e = day.entries[0]!;
  assert.equal(e.requests, 36);
  // Expected: each independent request's provider cost, 1% of it rounded up on its own (devnet: dev_share_bps 100, no royalty).
  const indep = records.filter((r) => r.buyer !== sha("verifier-account"));
  assert.equal(indep.length, 36);
  const expected = indep.reduce((a, r) => {
    const rc = r.receipt!.receipt;
    const cost = providerCost({ promptTokens: rc.promptTokens, completionTokens: rc.completionTokens, cachedTokens: rc.cachedTokens }, { priceIn: BigInt(r.offer.priceIn), priceOut: BigInt(r.offer.priceOut), priceCached: BigInt(r.offer.priceCached) });
    return a + (cost * 100n + 9_999n) / 10_000n;
  }, 0n);
  assert.equal(e.amountMicro, expected);
  assert.equal(day.totalMicro, expected);
  assert.ok(verifyProof(fromHex(day.root), fromHex(e.hash), e.proof.map((p) => fromHex(p))));

  // The service books the same shares while ingesting the feed, and posts the same root.
  const store = new Store();
  const v = new Verifier({ gateway: client, keys: [], store, reference: {} as never, tokenizer: (m) => (m === STUB_MANIFEST ? Promise.resolve(stubTokenizer()) : undefined), listedManifests: () => [STUB_MANIFEST] });
  await v.ingestFeed();
  const booked = v.usageDay(epoch, new Set([sha("verifier-account")]));
  assert.equal(booked.root, day.root);
  assert.equal(booked.totalMicro, expected);
  assert.ok(store.reports("usage").some((r) => r.kind === "usage" && r.root === day.root && r.totalMicro === expected.toString()));
});

test("a request the chat template refuses is set aside, and the feed goes on past it", async () => {
  const client = new GatewayClient(gw.url, keyFor("v4 verifier"));
  const all = (await client.feed("", 500)).records;
  const bad = all[0]!.requestId;
  const tok = Object.create(stubTokenizer(), {
    promptIds: { value: (m: { content: string }[], extra: Record<string, unknown>) => {
      if (m[0]!.content === (all[0]!.request.messages as { content: string }[])[0]!.content) throw new Error("Conversation roles must alternate");
      return stubTokenizer().promptIds(m as never, extra);
    } },
  }) as ReturnType<typeof stubTokenizer>;
  const store = new Store();
  const v = new Verifier({ gateway: client, keys: [], store, reference: {} as never, tokenizer: () => Promise.resolve(tok), listedManifests: () => [STUB_MANIFEST] });
  assert.equal(await v.ingestFeed(), all.length);
  assert.ok(store.hasRecount(bad));
  const rows = store.recounts(all[0]!.provider, all[0]!.manifestRoot, 0);
  assert.equal(rows.filter((r) => !r.recountable).length, all.filter((r) => JSON.stringify(r.request.messages) === JSON.stringify(all[0]!.request.messages)).length);
  assert.ok(rows.some((r) => r.recountable));
});
