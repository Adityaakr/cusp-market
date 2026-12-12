/**
 * The trust page must never show a measurement that was not taken, and must label every provider declaration
 * as self-reported. Run: npm run test:cusp
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { displayScore, trustProfile } from "./trust.ts";
import type { Provider } from "./types.ts";

function provider(over: Partial<Provider> = {}, record: Partial<Provider["record"]> = {}): Provider {
  return {
    id: "p1",
    owner: "owner",
    name: "Atlas Compute",
    endpoint: "http://127.0.0.1:18201",
    models: ["cusp-stub/llama-3.1-8b-instruct"],
    bond: 2000,
    bondLocked: 600,
    attestation: false,
    status: "active",
    registeredAt: Date.UTC(2026, 11, 1),
    score: null,
    record: {
      deliveredShare: 1,
      uptime: 1,
      latencyP50Ms: 0,
      latencyP95Ms: 0,
      spotChecksRun: 0,
      spotChecksPassed: 0,
      loggingSince: Date.UTC(2026, 11, 1),
      slashEvents: [],
      probesRun: 0,
      latencySamples: 0,
      tokensOwed: 0,
      latencyStat: "mean-max",
      ...record,
    },
    ...over,
  };
}

const byKey = (facts: { key: string }[]) => Object.fromEntries(facts.map((f) => [f.key, f]));

test("a fresh chain provider shows no data instead of default 100% uptime or delivery", () => {
  const t = byKey(trustProfile(provider(), "chain").verified) as Record<string, { value: string; hasData: boolean }>;
  for (const k of ["uptime", "latency", "spot", "delivered"]) {
    assert.equal(t[k].hasData, false, k);
    assert.equal(t[k].value, "No data yet", k);
  }
  assert.equal(t.bond.hasData, true);
  assert.match(t.bond.value, /\$2,000\.00 posted · \$600\.00 locked · \$1,400\.00 free/);
});

test("chain latency is labelled mean / max, the numbers the program stores", () => {
  const t = byKey(trustProfile(provider({}, { latencySamples: 12, latencyP50Ms: 41, latencyP95Ms: 90 }), "chain").verified) as Record<string, { label: string; value: string }>;
  assert.equal(t.latency.label, "Latency, mean / max");
  assert.equal(t.latency.value, "41 ms / 90 ms");
});

test("measured facts carry their counts", () => {
  const t = byKey(
    trustProfile(provider({}, { probesRun: 40, uptime: 0.975, tokensOwed: 2_000_000, deliveredShare: 0.99, spotChecksRun: 5, spotChecksPassed: 5 }), "chain").verified,
  ) as Record<string, { value: string }>;
  assert.equal(t.uptime.value, "97.5% of 40 probes");
  assert.match(t.delivered.value, /^99(\.0)?% of 2M owed$/);
  assert.equal(t.spot.value, "5 of 5 passed");
});

test("a real model's spot checks read not verified, whatever the record says (M0 G-5)", () => {
  const t = byKey(
    trustProfile(provider({ models: ["GLM-5.3"] }, { spotChecksRun: 9, spotChecksPassed: 9 }), "chain").verified,
  ) as Record<string, { value: string; hasData: boolean }>;
  assert.equal(t.spot.value, "Not verified");
  assert.equal(t.spot.hasData, false);
});

test("hardware attestation and model claims are self-reported, never verified", () => {
  const prof = trustProfile(provider({ attestation: true }), "chain");
  assert.ok(prof.selfReported.every((f) => f.source === "provider"));
  assert.ok(prof.verified.every((f) => f.source === "program" || f.source === "attestor"));
  const tee = byKey(prof.selfReported).tee as { value: string };
  assert.equal(tee.value, "Declared");
  assert.ok(!prof.verified.some((f) => /attest|TEE/i.test(f.label)));
});

test("local demo facts say they are simulated", () => {
  const p = provider({}, { probesRun: undefined, latencySamples: undefined, tokensOwed: undefined, latencyStat: undefined, latencyP50Ms: 400, latencyP95Ms: 900 });
  const prof = trustProfile(p, "local");
  assert.ok(prof.verified.every((f) => f.basis.includes("Simulated in this browser")));
  assert.equal((byKey(prof.verified).latency as { label: string }).label, "Latency, p50 / p95");
});

test("the program's Score wins over the local formula; unrated stays unrated", () => {
  assert.equal(displayScore(provider({ score: 87 }), 99), 87);
  assert.equal(displayScore(provider({ score: null }), 99), null);
  assert.equal(displayScore(provider({ score: undefined }), 99), 99);
});
