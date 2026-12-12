/**
 * The Solana Agent Registry (8004) pieces CUSP shares between the gateway and the site. The log fixture is real
 * output of the devnet agent-registry-8004 binary on a local validator (scripts/agent-registry.sh --logs).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { sha256 } from "@noble/hashes/sha256";
import { Keypair } from "@solana/web3.js";

import { bytesToHex, sha256Hex, signingKeyFromSecret, signReceipt, type ServeReceipt } from "../src/index";
import {
  AGENT_REGISTRY_8004_DEVNET,
  CARD_KEYS,
  cardEntries,
  decodeRegistryEvent,
  deliveryOutcome,
  feedbackFor,
  outcomeBytes,
  outcomeHash,
  parseCard,
  registryEventsFromLogs,
  summarizeFeedback,
  type CuspOutcome,
  type NewFeedbackEvent,
  type ProviderCard,
  type RegistryEvent,
} from "../src/agent-registry";

interface LogFixture {
  registry: string;
  asset: string;
  attestor: string;
  reviewer: string;
  outcomes: CuspOutcome[];
  logs: Record<string, string[]>;
}
const fixture: LogFixture = JSON.parse(readFileSync(new URL("./fixtures/agent-registry-8004-logs.json", import.meta.url), "utf8"));

const provider = Keypair.generate().publicKey.toBase58();
const card: ProviderCard = { cuspProvider: provider, endpoint: "https://p.example/v1", models: ["a/b", "c/d"], lanes: ["spot"], tier: "T1" };

test("the card round-trips through metadata entries", () => {
  const entries = cardEntries(card);
  assert.deepEqual(entries.map(([k]) => k), Object.values(CARD_KEYS));
  assert.deepEqual(parseCard(Object.fromEntries(entries)), card);
});

test("the card refuses what the registry would refuse or a reader could misread", () => {
  assert.throws(() => cardEntries({ ...card, models: ["x".repeat(251)] }), /250/);
  assert.throws(() => cardEntries({ ...card, models: ["a,b"] }), /commas/);
  assert.throws(() => cardEntries({ ...card, models: [] }), /at least one/);
  assert.throws(() => cardEntries({ ...card, endpoint: "ftp://x" }), /http/);
  assert.throws(() => cardEntries({ ...card, cuspProvider: "not-an-address" }));
  assert.throws(() => cardEntries({ ...card, tier: "T9" as never }), /tier/);
});

test("parsing drops malformed declarations instead of guessing", () => {
  const got = parseCard({ [CARD_KEYS.cuspProvider]: "nope", [CARD_KEYS.endpoint]: "javascript:alert(1)", [CARD_KEYS.lanes]: "spot,moon", [CARD_KEYS.tier]: "T7", [CARD_KEYS.models]: "" });
  assert.deepEqual(got, { lanes: ["spot"] });
});

const delivery: CuspOutcome = { kind: "delivery", lane: "spot", cuspProvider: provider, from: 100, to: 200, tokensOwed: 12_000, tokensDelivered: 11_000, receipts: [] };

test("outcomes map to 8004 feedback with standard tags where one fits", () => {
  const d = feedbackFor(delivery, card.endpoint);
  assert.equal(d.tag1, "successRate");
  assert.equal(d.tag2, "cusp.spot");
  assert.equal(d.value, 9166n);
  assert.equal(d.valueDecimals, 2);
  assert.equal(d.score, 92);
  const s = feedbackFor({ kind: "settlement", lane: "spot", cuspProvider: provider, channel: "c", amount: "2250000", signature: "s", at: 1 }, card.endpoint);
  assert.deepEqual([s.tag1, s.value, s.valueDecimals, s.score], ["revenues", 2_250_000n, 6, undefined]);
  const m = feedbackFor({ kind: "miss", lane: "block", cuspProvider: provider, block: "b", refund: "1200000", penalty: "300000", signature: "s", at: 1 }, card.endpoint);
  assert.deepEqual([m.tag1, m.tag2, m.value, m.score], ["cusp.miss", "cusp.block", 1_200_000n, 0]);
});

test("feedback commits to the outcome's canonical bytes", () => {
  const p = feedbackFor(delivery, card.endpoint);
  assert.equal(bytesToHex(p.feedbackFileHash), bytesToHex(sha256(outcomeBytes(delivery))));
  assert.equal(p.feedbackUri, `cusp:outcome:sha256:${outcomeHash(delivery)}`);
  assert.equal(feedbackFor(delivery, card.endpoint, "https://gw.example/").feedbackUri, `https://gw.example/cusp/outcomes/${outcomeHash(delivery)}.json`);
  // Key order does not change the hash.
  const shuffled = Object.fromEntries(Object.entries(delivery).reverse()) as CuspOutcome;
  assert.equal(outcomeHash(shuffled), outcomeHash(delivery));
});

test("bad outcomes are refused before anything is signed", () => {
  assert.throws(() => feedbackFor({ ...delivery, tokensOwed: 0 }, card.endpoint), /owed/);
  assert.throws(() => feedbackFor({ ...delivery, tokensDelivered: 13_000 }, card.endpoint), /within/);
  assert.throws(() => feedbackFor({ ...delivery, to: 50 }, card.endpoint), /window/);
  assert.throws(() => feedbackFor({ kind: "settlement", lane: "spot", cuspProvider: provider, channel: "c", amount: "-5", signature: "s", at: 1 }, card.endpoint), /base units/);
  assert.throws(() => feedbackFor(delivery, "x".repeat(251)), /250/);
});

test("a delivery outcome counts only receipts that verify against the registered signers", () => {
  const key = Keypair.generate();
  const signer = signingKeyFromSecret(key.secretKey);
  const other = signingKeyFromSecret(Keypair.generate().secretKey);
  const r = (n: number, s = signer, p = provider): ServeReceipt => ({
    provider: p,
    signer: s.publicKey.toBase58(),
    block: null,
    channel: null,
    model: "a/b",
    weightsHash: sha256Hex("w"),
    requestHash: sha256Hex(`q${n}`),
    responseHash: sha256Hex(`r${n}`),
    promptTokens: 300,
    completionTokens: 700,
    totalTokens: 1000,
    latencyMs: 10,
    servedAt: n,
    nonce: String(n),
  });
  const good = [signReceipt(signer, r(1)), signReceipt(signer, r(2))];
  const tampered = signReceipt(signer, r(3));
  tampered.receipt.totalTokens = 99_000;
  const { outcome, rejected } = deliveryOutcome({
    lane: "spot",
    cuspProvider: provider,
    from: 0,
    to: 10,
    tokensOwed: 4000,
    receipts: [...good, signReceipt(other, r(4, other)), signReceipt(signer, r(5, signer, Keypair.generate().publicKey.toBase58())), tampered],
    expect: { receiptSigners: [key.publicKey] },
  });
  assert.equal(outcome.kind, "delivery");
  assert.equal(outcome.kind === "delivery" && outcome.tokensDelivered, 2000);
  assert.equal(outcome.kind === "delivery" && outcome.receipts.length, 2);
  assert.equal(rejected.length, 3);
  assert.throws(() => deliveryOutcome({ lane: "spot", cuspProvider: provider, from: 0, to: 1, tokensOwed: 1, receipts: [], expect: {} }), /signers/);
});

const allEvents = (): RegistryEvent[] => Object.values(fixture.logs).flatMap((l) => registryEventsFromLogs(l, fixture.registry));

test("real registry logs decode to the feedback CUSP wrote", () => {
  assert.equal(fixture.registry, AGENT_REGISTRY_8004_DEVNET);
  const evs = allEvents();
  const fb = evs.filter((e): e is NewFeedbackEvent => e.kind === "feedback");
  assert.equal(fb.length, 5, "three attestations, one to revoke, one open review");
  assert.equal(evs.filter((e) => e.kind === "revoked").length, 1);
  for (const o of fixture.outcomes) {
    const e = fb.find((x) => x.feedbackUri === `cusp:outcome:sha256:${outcomeHash(o)}`);
    assert.ok(e, `attestation for ${o.kind}`);
    const plan = feedbackFor(o, e.endpoint);
    assert.equal(e.asset, fixture.asset);
    assert.equal(e.client, fixture.attestor);
    assert.equal(e.feedbackFileHash, outcomeHash(o), "the on-chain file hash is the outcome's hash");
    assert.deepEqual([e.tag1, e.tag2, e.value, e.valueDecimals, e.score], [plan.tag1, plan.tag2, plan.value, plan.valueDecimals, plan.score ?? null]);
    assert.equal(e.atomEnabled, plan.score !== undefined, "ATOM runs only for scored feedback");
  }
  const open = fb.find((e) => e.client === fixture.reviewer);
  assert.deepEqual([open?.tag1, open?.score], ["starred", 80]);
});

test("program data logged by another program is ignored", () => {
  const sig = Object.keys(fixture.logs)[0];
  const logs = fixture.logs[sig];
  const data = logs.filter((l) => l.startsWith("Program data: "));
  assert.ok(data.length > 0);
  const impostor = "Impost0r1111111111111111111111111111111111";
  const spoof = [`Program ${impostor} invoke [1]`, ...data, `Program ${impostor} success`];
  assert.deepEqual(registryEventsFromLogs(spoof, fixture.registry), []);
  // ...including when the impostor is invoked by the registry's caller after the registry returned.
  assert.equal(registryEventsFromLogs([...logs, ...spoof], fixture.registry).length, registryEventsFromLogs(logs, fixture.registry).length);
  // Anything that is not a feedback event, or is cut short, decodes to nothing rather than throwing.
  assert.equal(decodeRegistryEvent(new Uint8Array(40)), null);
  assert.deepEqual(registryEventsFromLogs([`Program ${fixture.registry} invoke [1]`, "Program data: DqI6woMqC5U=", `Program ${fixture.registry} success`], fixture.registry), []);
});

test("the summary keeps CUSP's attestations apart from everyone else's and honours revocations", () => {
  const { attested, others } = summarizeFeedback(fixture.asset, allEvents(), [fixture.attestor]);
  assert.equal(attested.count, 3);
  assert.equal(attested.revoked, 1);
  assert.equal(attested.deliveryRecords, 1);
  assert.equal(attested.deliveredShare, 0.9166);
  assert.equal(attested.misses, 1);
  assert.equal(attested.settledUsdc, 2.25);
  assert.deepEqual(others, { count: 1, clients: 1 });
  // Nobody is an attestor: every review is an open one.
  const none = summarizeFeedback(fixture.asset, allEvents(), []);
  assert.equal(none.attested.count, 0);
  assert.equal(none.attested.deliveredShare, null);
  assert.equal(none.others.count, 4);
  // Another agent's events never count.
  assert.equal(summarizeFeedback(Keypair.generate().publicKey.toBase58(), allEvents(), [fixture.attestor]).attested.count, 0);
});

test("a revocation only cancels feedback from the same client", () => {
  const evs = allEvents();
  const rev = evs.find((e) => e.kind === "revoked")!;
  const forged: RegistryEvent = { ...rev, client: fixture.reviewer, feedbackIndex: 0n };
  const base = summarizeFeedback(fixture.asset, evs, [fixture.attestor]).attested.count;
  assert.equal(summarizeFeedback(fixture.asset, [...evs, forged], [fixture.attestor]).attested.count, base);
});
