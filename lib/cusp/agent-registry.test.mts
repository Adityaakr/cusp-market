/**
 * A provider's Solana Agent Registry (8004) record on the trust page: CUSP-attested facts stay under Verified,
 * the provider's 8004 card under Self-reported, and the registry's open reputation in its own group.
 * Run: npm run test:cusp
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentRegistryReading } from "@cusp/sdk/agent-registry";

import { agentRegistryFacts } from "./agent-registry.ts";
import { trustProfile } from "./trust.ts";
import type { Provider } from "./types.ts";

const PROVIDER = "D9kuamRMxFKPNWKTRj1VgtQKaKyfRQanB7KnStYVHBQp";

function provider(reading?: AgentRegistryReading): Provider {
  return {
    id: PROVIDER,
    owner: "8oGzgLD1PKpeaRov8yNJhXyupM4KR2gsZ3edAfBh5B1p",
    name: "Atlas Compute",
    endpoint: "https://provider.cusp.invalid/v1",
    models: ["meta-llama/Llama-3.1-8B-Instruct"],
    bond: 2000,
    bondLocked: 600,
    attestation: false,
    status: "active",
    registeredAt: Date.UTC(2026, 11, 1),
    score: null,
    record: { deliveredShare: 1, uptime: 1, latencyP50Ms: 0, latencyP95Ms: 0, spotChecksRun: 0, spotChecksPassed: 0, loggingSince: Date.UTC(2026, 11, 1), slashEvents: [], probesRun: 0, latencySamples: 0, tokensOwed: 0, latencyStat: "mean-max" },
    agentRegistry: reading,
  };
}

/** Shaped like the localnet scenario's reading (scripts/agent-registry.sh). */
function reading(over: Partial<AgentRegistryReading> = {}): AgentRegistryReading {
  return {
    cluster: "devnet",
    registryProgram: "8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C",
    asset: "3SrBqzgvPE5nt6nJKZbovvU1XRC5eYiM98BwnGkqGLN7",
    owner: "8oGzgLD1PKpeaRov8yNJhXyupM4KR2gsZ3edAfBh5B1p",
    agentUri: "https://provider.cusp.invalid/.well-known/agent-registration.json",
    ownerMatchesProvider: true,
    walletIsReceiptSigner: true,
    declared: { cuspProvider: PROVIDER, endpoint: "https://provider.cusp.invalid/v1", models: ["meta-llama/Llama-3.1-8B-Instruct", "Qwen/Qwen2.5-7B-Instruct"], lanes: ["spot", "block"], tier: "T1" },
    attested: { attestors: ["yKX7bbDcWvctbbqdfd42zxn7dq9gfmrkVhuZLLxR3Dt"], count: 3, revoked: 1, deliveredShare: 0.9166, deliveryRecords: 1, misses: 1, settledUsdc: 2.25, firstSlot: 35, lastSlot: 44 },
    atom: { trustTier: 0, qualityScore: 3.91, confidence: 0, feedbackCount: 4, uniqueClients: 2 },
    others: { count: 1, clients: 1 },
    readAt: 1_797_107_970_825,
    ...over,
  };
}

const byKey = <T extends { key: string }>(facts: T[]) => Object.fromEntries(facts.map((f) => [f.key, f])) as Record<string, T>;

test("the three groups never mix sources", () => {
  const prof = trustProfile(provider(reading()), "chain");
  assert.ok(prof.verified.every((f) => f.source === "program" || f.source === "attestor" || f.source === "registry"));
  assert.ok(prof.selfReported.every((f) => f.source === "provider"));
  assert.ok(prof.open.length > 0 && prof.open.every((f) => f.source === "open"));
  // ATOM counts anyone's reviews, so it is never Verified.
  assert.ok(!prof.verified.some((f) => /ATOM|review/i.test(f.label)));
  // The provider's own 8004 claims are never Verified.
  assert.ok(!prof.verified.some((f) => /card|tier|models/i.test(f.label)));
});

test("a linked record shows CUSP's attestations with their counts", () => {
  const v = byKey(agentRegistryFacts(reading(), provider()).verified);
  assert.equal(v["8004-identity"].value, "agent 3SrBqz…kqGLN7 on devnet · same owner");
  assert.equal(v["8004-identity"].hasData, true);
  assert.equal(v["8004-wallet"].value, "A registered receipt key");
  assert.equal(v["8004-attested"].value, "3 on chain · 1 revoked");
  assert.match(v["8004-delivered"].value, /^91\.7% over 1 window$/);
  assert.equal(v["8004-settled"].value, "$2.25 settled · 1 miss");
  assert.ok(Object.values(v).every((f) => f.hasData));
});

test("an agent owned by someone else links nothing to the provider", () => {
  const facts = agentRegistryFacts(reading({ ownerMatchesProvider: false, owner: "7GBwZnacox55u8gY1FjmvdaaCQEfVrXVx2ehzmFB4yNQ" }), provider());
  const v = byKey(facts.verified);
  assert.equal(v["8004-identity"].value, "Owner differs from this provider's");
  assert.match(v["8004-identity"].basis, /nothing below is linked/);
  assert.ok(facts.verified.every((f) => !f.hasData));
});

test("an unchecked owner is not shown as verified", () => {
  const facts = agentRegistryFacts(reading({ ownerMatchesProvider: null, walletIsReceiptSigner: null }), provider());
  assert.equal(byKey(facts.verified)["8004-identity"].value, "Owner not checked");
  assert.equal(byKey(facts.verified)["8004-wallet"].value, "Not checked");
  assert.ok(facts.verified.every((f) => !f.hasData));
});

test("no attestations yet reads no data, not zero", () => {
  const v = byKey(agentRegistryFacts(reading({ attested: { attestors: ["a"], count: 0, revoked: 0, deliveredShare: null, deliveryRecords: 0, misses: 0, settledUsdc: 0, firstSlot: null, lastSlot: null } }), provider()).verified);
  for (const k of ["8004-attested", "8004-delivered", "8004-settled"]) {
    assert.equal(v[k].value, "No data yet", k);
    assert.equal(v[k].hasData, false, k);
  }
});

test("the 8004 card is self-reported, and flagged when it does not match CUSP", () => {
  const s = byKey(agentRegistryFacts(reading(), provider()).selfReported);
  assert.equal(s["8004-card"].value, "tier T1 · spot + block lanes");
  assert.match(s["8004-card"].basis, /CUSP's tier comes from its attestations/);
  assert.match(s["8004-models"].basis, /not listed blocks for/);
  const other = byKey(agentRegistryFacts(reading({ declared: { cuspProvider: "7GBwZnacox55u8gY1FjmvdaaCQEfVrXVx2ehzmFB4yNQ", tier: "T3" } }), provider()).selfReported);
  assert.match(other["8004-card"].basis, /another CUSP provider/);
  assert.equal(other["8004-card"].hasData, false);
});

test("open reputation says who wrote it", () => {
  const o = byKey(agentRegistryFacts(reading(), provider()).open);
  assert.equal(o["8004-atom"].value, "Unrated · quality 4 · confidence 0");
  assert.match(o["8004-atom"].basis, /Anyone can review/);
  assert.equal(o["8004-others"].value, "1 from 1 reviewer");
  assert.equal(byKey(agentRegistryFacts(reading({ atom: null }), provider()).open)["8004-atom"].value, "ATOM not enabled");
});

test("a provider without an 8004 record is unchanged", () => {
  const prof = trustProfile(provider(), "chain");
  assert.deepEqual(prof.open, []);
  assert.ok(!prof.verified.some((f) => f.key.startsWith("8004")));
});
