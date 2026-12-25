/** A buyer agent's policy hash and its registration on the Solana Agent Registry (8004). */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sha256 } from "@noble/hashes/sha256";
import { Keypair, PublicKey } from "@solana/web3.js";

import {
  AGENT_KEYS,
  AGENT_REGISTRY_8004_DEVNET,
  agentAccount,
  agentMetadataAccount,
  MAINNET_GENESIS_HASH,
  mainnetProblem,
  parseRegistration,
  policyDocument,
  policyHash,
  registerBuyerAgent,
  registrationAccounts,
  registrationProblem,
  registryCollection,
  revokeAgentIx,
  setMetadataIx,
  updatePolicyHashIx,
} from "../src/agent-onchain";
import { MAX_TRANSACTION_BYTES, transactionBytes } from "../src/provider-tx";

const key = () => Keypair.generate().publicKey.toBase58();
const agent = key();
const owner = key();
const PROGRAM = new PublicKey(AGENT_REGISTRY_8004_DEVNET);
const enc = (s: string) => new TextEncoder().encode(s);
const pda = (...seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0].toBase58();

const rules = { request_cap_micro: "20000", daily_cap_micro: "500000", allowed_models: ["qwen/qwen3-8b", "openai/gpt-oss-20b"], min_tier: "signed", max_price: { prompt: 0.5, completion: null }, rate_limit_per_min: 30, expires_at: null };

test("the policy hash covers the rules that are set, in one canonical form", () => {
  assert.equal(policyDocument(rules), '{"allowed_models":["openai/gpt-oss-20b","qwen/qwen3-8b"],"daily_cap_micro":"500000","max_price":{"prompt":0.5},"min_tier":"signed","rate_limit_per_min":30,"request_cap_micro":"20000","v":"cusp.agent-policy.v1"}');
  assert.equal(policyHash(rules), Buffer.from(sha256(enc(policyDocument(rules)))).toString("hex"));
  assert.equal(policyDocument({}), '{"v":"cusp.agent-policy.v1"}');
});

test("the same rules hash the same however they are written; any change of a rule changes the hash", () => {
  const h = policyHash(rules);
  assert.equal(policyHash({ ...rules, allowed_models: ["openai/gpt-oss-20b", "qwen/qwen3-8b", "qwen/qwen3-8b"], daily_cap_micro: "0500000", backup_model: null }), h);
  // The gateway's row also carries a name, spend and the pause: none of them is a rule.
  assert.equal(policyHash({ ...rules, name: "x", paused: true, spent_today_micro: "5" } as never), h);
  for (const change of [{ request_cap_micro: "20001" }, { daily_cap_micro: null }, { total_cap_micro: "1" }, { allowed_models: ["qwen/qwen3-8b"] }, { allowed_models: null }, { backup_model: "qwen/qwen3-8b" }, { allowed_providers: ["a"] }, { min_tier: "audited" }, { max_price: { prompt: 0.5, completion: 1 } }, { rate_limit_per_min: 31 }, { expires_at: 1_798_761_600_000 }, { approval_above_micro: "1" }])
    assert.notEqual(policyHash({ ...rules, ...change }), h, JSON.stringify(change));
});

test("addresses match web3.js", () => {
  const a = new PublicKey(agent).toBytes();
  assert.equal(agentAccount(agent), pda(enc("agent"), a));
  assert.equal(agentMetadataAccount(agent, "cusp.role"), pda(enc("agent_meta"), a, sha256(enc("cusp.role")).slice(0, 16)));
});

test("the whole registration fits in one transaction, signed by the owner and the agent's key", () => {
  const ixs = registerBuyerAgent({ agent, owner, collection: key(), policyHash: policyHash(rules), uri: `https://api.cusp.fi/v1/agents/${agent}/card.json`, link: `https://cusp.fi/app/agents/${agent}` });
  assert.ok(transactionBytes(owner, ixs) <= MAX_TRANSACTION_BYTES, String(transactionBytes(owner, ixs)));
  assert.deepEqual([...new Set(ixs.flatMap((i) => i.keys.filter((k) => k.isSigner).map((k) => k.pubkey)))].sort(), [agent, owner].sort());
  // Later writes need only the owner: an agent can neither change its rules nor undo a revocation.
  for (const ix of [updatePolicyHashIx({ agent, owner, policyHash: "00" }), revokeAgentIx({ agent, owner })]) assert.deepEqual(ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey), [owner]);
  assert.equal(revokeAgentIx({ agent, owner }).data.at(-1), 1, "a revocation cannot be changed");
  assert.throws(() => setMetadataIx({ agent, owner, key: "k", value: "x".repeat(251) }), /250/);
});

const u32 = (n: number) => Uint8Array.of(n & 255, n >> 8, 0, 0);
const s = (x: string) => [u32(enc(x).length), enc(x)];
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const pk = (k: string) => new PublicKey(k).toBytes();
const meta = (k: string, v: string, of = agent) => cat(Uint8Array.of(48, 145, 12, 249, 176, 141, 197, 187), pk(of), Uint8Array.of(0, 255), ...s(k), ...s(v));
const account = (of = agent, by = owner, wallet = false) =>
  cat(Uint8Array.of(241, 119, 69, 140, 233, 9, 112, 50), pk(key()), pk(by), pk(by), pk(of), Uint8Array.of(255, 1), wallet ? cat(Uint8Array.of(1), pk(key())) : Uint8Array.of(0), new Uint8Array(120), Uint8Array.of(0, 0, 0), ...s("https://x.test/card.json"), ...s("Agent"), ...s(""));
const hash = policyHash(rules);
const onChain = (o: { role?: string; key?: string; hash?: string; status?: string; owner?: string } = {}) => [
  account(agent, o.owner ?? owner),
  meta(AGENT_KEYS.role, o.role ?? "buyer"),
  meta(AGENT_KEYS.agentKey, o.key ?? agent),
  meta(AGENT_KEYS.policyHash, o.hash ?? hash),
  meta(AGENT_KEYS.links, "https://x.test"),
  o.status ? meta(AGENT_KEYS.status, o.status) : null,
];

test("a registration reads back from raw accounts", () => {
  assert.equal(registrationAccounts(agent).length, onChain().length);
  assert.deepEqual(parseRegistration(agent, onChain()), { agent, owner, uri: "https://x.test/card.json", role: "buyer", agentKey: agent, policyHash: hash, links: "https://x.test", revoked: false });
  assert.equal(parseRegistration(agent, [account(agent, owner, true), ...onChain().slice(1)])?.uri, "https://x.test/card.json");
  assert.equal(parseRegistration(agent, [null, null, null, null, null, null]), null);
  // Another agent's accounts are never taken for this one's.
  assert.equal(parseRegistration(agent, [account(key()), ...onChain().slice(1)]), null);
  assert.equal(parseRegistration(agent, [account(), meta(AGENT_KEYS.role, "buyer", key()), ...onChain().slice(2)])?.role, null);
});

test("each way a registration can be wrong is named", () => {
  const want = { agent, owner, policyHash: hash };
  const problem = (o: Parameters<typeof onChain>[0]) => registrationProblem(parseRegistration(agent, onChain(o)), want);
  assert.equal(problem({}), null);
  assert.equal(registrationProblem(null, want), "not_registered");
  assert.equal(problem({ owner: key() }), "owner_mismatch");
  assert.equal(problem({ role: "provider" }), "not_a_buyer");
  assert.equal(problem({ key: key() }), "not_a_buyer");
  assert.equal(problem({ status: "revoked" }), "revoked");
  assert.equal(problem({ hash: policyHash({}) }), "policy_hash_mismatch");
});

test("mainnet is refused by URL and by genesis hash", () => {
  assert.ok(mainnetProblem("https://api.mainnet-beta.solana.com", null));
  assert.ok(mainnetProblem("https://rpc.example", MAINNET_GENESIS_HASH));
  assert.equal(mainnetProblem("https://api.devnet.solana.com", "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"), null);
});

test("the collection comes from the registry's root config (devnet's own bytes)", () => {
  const root = Buffer.from("KtgIUhPR3/ZNOlGXG9QvQs2sjWMiCse1PcKAj6OJ1RFAG5b6EAq9YROqOPm3p8r3LqLHdO+o3JzoPantQIb7ZzOBl+8Ftb45/A==", "base64");
  assert.equal(registryCollection(root), "6CTyGPcn8dMwKEqgtvx2XCpkGUd7uqCVK6937RSM5bhA");
  assert.throws(() => registryCollection(null), /not on this cluster/);
});
