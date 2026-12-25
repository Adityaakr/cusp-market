import assert from "node:assert/strict";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { AGENT_KEYS, policyHash, registrationAccounts, type AgentPolicy } from "@cusp/sdk/agent-onchain";
import { CHECK_WORDS, checkOnChain, keyFile, newAgentKey } from "./agent-onchain.ts";
import { base58Decode } from "./crypto.ts";

const enc = new TextEncoder();
const str = (s: string) => [enc.encode(s).length, 0, 0, 0, ...enc.encode(s)];
const OWNER = newAgentKey();
const AGENT = newAgentKey();
const rules: AgentPolicy = { daily_cap_micro: "500000", allowed_models: ["qwen/qwen3-8b"], min_tier: "signed" };

/** The registry's accounts for the agent, in the order asked. */
const chain = (o: { hash: string; owner?: string; revoked?: boolean }) => async (addresses: string[]) => {
  assert.deepEqual(addresses, registrationAccounts(AGENT.address));
  const id = [...AGENT.publicKey];
  const owner = [...base58Decode(o.owner ?? OWNER.address)];
  const entry = Uint8Array.from([241, 119, 69, 140, 233, 9, 112, 50, ...Array(32).fill(0), ...owner, ...owner, ...id, 255, 1, 0, ...Array(120).fill(0), 0, 0, 0, ...str("https://x.test"), ...str("Agent"), ...str("")]);
  const meta = (k: string, v: string) => Uint8Array.from([48, 145, 12, 249, 176, 141, 197, 187, ...id, 0, 255, ...str(k), ...str(v)]);
  const found: Record<string, string> = { [AGENT_KEYS.role]: "buyer", [AGENT_KEYS.agentKey]: AGENT.address, [AGENT_KEYS.policyHash]: o.hash, ...(o.revoked ? { [AGENT_KEYS.status]: "revoked" } : {}) };
  return [entry, ...Object.values(AGENT_KEYS).map((k) => (found[k] ? meta(k, found[k]!) : null))].slice(0, addresses.length);
};
const check = (r: AgentPolicy, o: Parameters<typeof chain>[0]) => checkOnChain({ agent: AGENT.address, owner: OWNER.address, rules: r }, chain(o));

test("the compare button: the rules shown against the hash the owner signed", async () => {
  const signed = policyHash(rules);
  assert.equal((await check(rules, { hash: signed })).problem, null);
  const changed = await check({ ...rules, daily_cap_micro: "900000" }, { hash: signed });
  assert.equal(changed.problem, "policy_hash_mismatch");
  assert.equal(changed.registration?.policyHash, signed);
  assert.notEqual(changed.hash, signed);
  assert.equal((await check(rules, { hash: signed, owner: AGENT.address })).problem, "owner_mismatch");
  assert.equal((await check(rules, { hash: signed, revoked: true })).problem, "revoked");
  const none = await checkOnChain({ agent: AGENT.address, owner: OWNER.address, rules }, async (a) => a.map(() => null));
  assert.equal(none.problem, "not_registered");
  for (const w of Object.values(CHECK_WORDS)) assert.ok(w.endsWith("."));
});

test("the agent's key is a Solana keypair file for the address that is registered", () => {
  const k = newAgentKey();
  const file = Uint8Array.from(JSON.parse(keyFile(k)) as number[]);
  assert.equal(file.length, 64);
  assert.deepEqual(file.slice(32), base58Decode(k.address));
  assert.deepEqual(ed25519.getPublicKey(file.slice(0, 32)), file.slice(32));
});
