/**
 * A buyer agent on the Solana Agent Registry (8004), without web3.js or the registry's SDK, so the gateway Worker, the
 * site and an agent share one implementation.
 *
 * - The policy hash: sha256 of the canonical JSON of an agent's spending rules (`GET /v1/keys` field names). The owner
 *   writes it to the registry; anyone holding the rules can recompute it.
 * - The registration: an 8004 agent whose id (its Metaplex Core asset) is the agent's own public key and whose owner is
 *   the owner's wallet. The agent's key co-signs it, so nobody can register a key they do not hold. `cusp.*` metadata
 *   says what the agent is, and only the owner's wallet can change it.
 * - Reading it back from raw account data, from any RPC.
 *
 * Account layouts and discriminators are pinned to agent-registry-8004 as read by the 8004-solana 0.8.5 SDK
 * (gateway/test/agent-onchain.test.ts compares every instruction with that SDK's). Devnet and localnet only.
 */
import { sha256 } from "@noble/hashes/sha256";

import { decodeBase58, encodeBase58 } from "./base58";
import { canonicalJson } from "./canonical";
import { concat, derive, hexOfBytes, str, utf8, type Ix } from "./provider-tx";

/** agent-registry-8004 on devnet (identity + reputation). */
export const AGENT_REGISTRY_8004_DEVNET = "8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C";
/** The ATOM reputation engine on devnet, called by the registry through CPI on every feedback. */
export const ATOM_ENGINE_DEVNET = "AToMufS4QD6hEXvcvBDg9m1AHeCLpmZQsyfYa5h9MwAF";
/** The mainnet deployments, listed so tooling can refuse them: CUSP never writes there from this work. */
export const AGENT_REGISTRY_8004_MAINNET = "8oo4dC4JvBLwy5tGgiH3WwK4B9PWxL9Z4XjA2jzkQMbQ";
export const ATOM_ENGINE_MAINNET = "AToMw53aiPQ8j7iHVb4fGt6nzUNxUhcPc3tbPBZuzVVb";
/** Genesis hash of mainnet-beta; a connection that reports it is refused. */
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const MPL_CORE = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";

/** The registry's on-chain limits (identity/state.rs, reputation/instructions.rs). */
export const REGISTRY_LIMITS = { key: 32, value: 250, uri: 250, tag: 32, endpoint: 250 } as const;

/** Why this RPC may not be used for the registry, or null: mainnet is refused by URL and by genesis hash. */
export function mainnetProblem(rpcUrl: string, genesisHash: string | null): string | null {
  if (/mainnet/i.test(rpcUrl)) return "the RPC URL names mainnet";
  if (genesisHash === MAINNET_GENESIS_HASH) return "the RPC reports mainnet's genesis hash";
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Policy hash
// ---------------------------------------------------------------------------------------------------------------

export const AGENT_POLICY_VERSION = "cusp.agent-policy.v1";

/** An agent's rules as the gateway returns them (docs/agent-wallets.md). A missing field and null both mean no rule. */
export interface AgentPolicy {
  request_cap_micro?: string | null;
  daily_cap_micro?: string | null;
  total_cap_micro?: string | null;
  allowed_models?: string[] | null;
  backup_model?: string | null;
  allowed_providers?: string[] | null;
  min_tier?: string | null;
  max_price?: { prompt?: number | null; completion?: number | null } | null;
  rate_limit_per_min?: number | null;
  expires_at?: number | null;
  approval_above_micro?: string | null;
}

const amount = (v: string | null | undefined) => (v == null ? undefined : BigInt(v).toString());
const names = (v: string[] | null | undefined) => (v == null ? undefined : [...new Set(v)].sort());

/**
 * The canonical JSON the policy hash covers: the rules that are set and nothing else, amounts without leading zeros,
 * lists without repeats in code-unit order. The agent's name and whether it is paused are not rules, so changing them
 * leaves the hash alone.
 */
export function policyDocument(p: AgentPolicy): string {
  const price = { prompt: p.max_price?.prompt ?? undefined, completion: p.max_price?.completion ?? undefined };
  return canonicalJson({
    v: AGENT_POLICY_VERSION,
    request_cap_micro: amount(p.request_cap_micro),
    daily_cap_micro: amount(p.daily_cap_micro),
    total_cap_micro: amount(p.total_cap_micro),
    allowed_models: names(p.allowed_models),
    backup_model: p.backup_model ?? undefined,
    allowed_providers: names(p.allowed_providers),
    min_tier: p.min_tier ?? undefined,
    max_price: price.prompt === undefined && price.completion === undefined ? undefined : price,
    rate_limit_per_min: p.rate_limit_per_min ?? undefined,
    expires_at: p.expires_at ?? undefined,
    approval_above_micro: amount(p.approval_above_micro),
  });
}

/** sha256 of `policyDocument`, as 64 hex characters. */
export const policyHash = (p: AgentPolicy): string => hexOfBytes(sha256(utf8(policyDocument(p))));

// ---------------------------------------------------------------------------------------------------------------
// Registration: what is written
// ---------------------------------------------------------------------------------------------------------------

/** The metadata of a buyer agent. `status` is written only when the owner revokes the agent. */
export const AGENT_KEYS = {
  role: "cusp.role",
  agentKey: "cusp.agent_key",
  policyHash: "cusp.policy_hash",
  links: "cusp.links",
  status: "cusp.status",
} as const;
export const AGENT_ROLE = "buyer";
export const AGENT_REVOKED = "revoked";

/** Anchor discriminators of the registry's instructions and accounts, as hex. */
const REGISTER_WITH_OPTIONS = Uint8Array.of(177, 175, 96, 41, 59, 166, 13, 6);
const SET_METADATA = Uint8Array.of(236, 60, 23, 48, 138, 69, 196, 153);
const ROOT_CONFIG = Uint8Array.of(42, 216, 8, 82, 19, 209, 223, 246);
const AGENT_ACCOUNT = Uint8Array.of(241, 119, 69, 140, 233, 9, 112, 50);
const METADATA_ENTRY = Uint8Array.of(48, 145, 12, 249, 176, 141, 197, 187);

const seeds = (...s: (string | Uint8Array)[]) => s.map((x) => (typeof x === "string" ? utf8(x) : x));
const metadataKeyHash = (key: string) => sha256(utf8(key)).slice(0, 16);

export const registryRootConfig = (programId = AGENT_REGISTRY_8004_DEVNET) => derive(seeds("root_config"), programId);
/** The registry's record of an agent. */
export const agentAccount = (agent: string, programId = AGENT_REGISTRY_8004_DEVNET) => derive(seeds("agent", decodeBase58(agent)), programId);
/** One metadata entry of an agent. */
export const agentMetadataAccount = (agent: string, key: string, programId = AGENT_REGISTRY_8004_DEVNET) => derive(seeds("agent_meta", decodeBase58(agent), metadataKeyHash(key)), programId);

const startsWith = (b: Uint8Array | null | undefined, d: Uint8Array): b is Uint8Array => !!b && b.length >= d.length && d.every((x, i) => b[i] === x);

/** The collection new agents join, from the registry's root config account. */
export function registryCollection(rootConfig: Uint8Array | null): string {
  if (!startsWith(rootConfig, ROOT_CONFIG) || rootConfig.length < 40) throw new Error("the agent registry is not on this cluster");
  return encodeBase58(rootConfig.subarray(8, 40));
}

const checked = (s: string, limit: number, what: string) => {
  if (utf8(s).length > limit) throw new RangeError(`${what} is over the registry's ${limit} bytes`);
  return s;
};

/** Write one metadata entry of an agent. The owner's wallet signs; an immutable entry can never change again. */
export function setMetadataIx(o: { agent: string; owner: string; key: string; value: string; immutable?: boolean; programId?: string }): Ix {
  const programId = o.programId ?? AGENT_REGISTRY_8004_DEVNET;
  checked(o.key, REGISTRY_LIMITS.key, "metadata key");
  checked(o.value, REGISTRY_LIMITS.value, `metadata ${o.key}`);
  return {
    programId,
    data: concat(SET_METADATA, metadataKeyHash(o.key), str(o.key), str(o.value), Uint8Array.of(o.immutable ? 1 : 0)),
    keys: [
      { pubkey: agentMetadataAccount(o.agent, o.key, programId), isSigner: false, isWritable: true },
      { pubkey: agentAccount(o.agent, programId), isSigner: false, isWritable: false },
      { pubkey: o.agent, isSigner: false, isWritable: false },
      { pubkey: o.owner, isSigner: true, isWritable: true },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
    ],
  };
}

/** Create the 8004 agent at the agent's own public key. The agent's key and the owner's wallet both sign. */
export function registerAgentIx(o: { agent: string; owner: string; collection: string; uri: string; programId?: string }): Ix {
  const programId = o.programId ?? AGENT_REGISTRY_8004_DEVNET;
  checked(o.uri, REGISTRY_LIMITS.uri, "agent URI");
  return {
    programId,
    // ATOM on, as for CUSP's providers, so attested outcomes also reach the registry's own score.
    data: concat(REGISTER_WITH_OPTIONS, str(o.uri), Uint8Array.of(1)),
    keys: [
      { pubkey: registryRootConfig(programId), isSigner: false, isWritable: false },
      { pubkey: derive(seeds("registry_config", decodeBase58(o.collection)), programId), isSigner: false, isWritable: false },
      { pubkey: agentAccount(o.agent, programId), isSigner: false, isWritable: true },
      { pubkey: o.agent, isSigner: true, isWritable: true },
      { pubkey: o.collection, isSigner: false, isWritable: true },
      { pubkey: o.owner, isSigner: true, isWritable: true },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: MPL_CORE, isSigner: false, isWritable: false },
    ],
  };
}

export interface BuyerAgent {
  /** The agent's public key: its registry id, and the signer of its requests and vouchers. */
  agent: string;
  /** The owner's wallet. */
  owner: string;
  policyHash: string;
  /** The agent's 8004 registration file. */
  uri: string;
  /** The agent's public page. */
  link: string;
}

/** The one transaction that registers a buyer agent with its metadata. Role and key can never change; the hash can. */
export function registerBuyerAgent(a: BuyerAgent & { collection: string; programId?: string }): Ix[] {
  const set = (key: string, value: string, immutable = false) => setMetadataIx({ agent: a.agent, owner: a.owner, key, value, immutable, programId: a.programId });
  return [
    registerAgentIx(a),
    set(AGENT_KEYS.role, AGENT_ROLE, true),
    set(AGENT_KEYS.agentKey, a.agent, true),
    set(AGENT_KEYS.policyHash, a.policyHash),
    set(AGENT_KEYS.links, a.link),
  ];
}

export const updatePolicyHashIx = (o: { agent: string; owner: string; policyHash: string; programId?: string }): Ix => setMetadataIx({ ...o, key: AGENT_KEYS.policyHash, value: o.policyHash });
/** Mark the agent revoked, for good: the entry is immutable. */
export const revokeAgentIx = (o: { agent: string; owner: string; programId?: string }): Ix => setMetadataIx({ ...o, key: AGENT_KEYS.status, value: AGENT_REVOKED, immutable: true });

// ---------------------------------------------------------------------------------------------------------------
// Registration: what the chain says
// ---------------------------------------------------------------------------------------------------------------

export interface AgentRegistration {
  agent: string;
  /** The wallet that owns the agent in the registry. */
  owner: string;
  uri: string;
  role: string | null;
  agentKey: string | null;
  policyHash: string | null;
  links: string | null;
  revoked: boolean;
}

const READ_KEYS = Object.values(AGENT_KEYS);

/** The accounts `parseRegistration` reads, in its order. */
export const registrationAccounts = (agent: string, programId = AGENT_REGISTRY_8004_DEVNET): string[] => [agentAccount(agent, programId), ...READ_KEYS.map((k) => agentMetadataAccount(agent, k, programId))];

class Cursor {
  private readonly b: Uint8Array;
  private at: number;
  constructor(b: Uint8Array, at: number) {
    this.b = b;
    this.at = at;
  }
  take(n: number): Uint8Array {
    if (this.at + n > this.b.length) throw new Error("registry account is truncated");
    const out = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  bytes(): Uint8Array {
    const s = this.take(4);
    return this.take(new DataView(s.buffer, s.byteOffset, 4).getUint32(0, true));
  }
  skipOption(n: number): void {
    if (this.take(1)[0]) this.take(n);
  }
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);

function metadataValue(data: Uint8Array | null | undefined, agent: string, key: string): string | null {
  if (!startsWith(data, METADATA_ENTRY)) return null;
  const c = new Cursor(data, 8);
  if (encodeBase58(c.take(32)) !== agent) return null;
  c.take(2); // immutable, bump
  return text(c.bytes()) === key ? text(c.bytes()) : null;
}

/** An agent's registration from the raw data of `registrationAccounts`; null when the agent is not registered. */
export function parseRegistration(agent: string, data: (Uint8Array | null)[]): AgentRegistration | null {
  const a = data[0];
  if (!startsWith(a, AGENT_ACCOUNT)) return null;
  const c = new Cursor(a, 8);
  c.take(64); // collection, creator
  const owner = encodeBase58(c.take(32));
  if (encodeBase58(c.take(32)) !== agent) return null;
  c.take(2); // bump, atom_enabled
  c.skipOption(32); // agent_wallet
  c.take(3 * 40); // feedback, response and revoke digests with their counts
  c.skipOption(32); // parent_asset
  c.take(2); // parent_locked, col_locked
  const uri = text(c.bytes());
  const meta = new Map(READ_KEYS.map((k, i) => [k, metadataValue(data[i + 1], agent, k)]));
  return {
    agent,
    owner,
    uri,
    role: meta.get(AGENT_KEYS.role) ?? null,
    agentKey: meta.get(AGENT_KEYS.agentKey) ?? null,
    policyHash: meta.get(AGENT_KEYS.policyHash) ?? null,
    links: meta.get(AGENT_KEYS.links) ?? null,
    revoked: meta.get(AGENT_KEYS.status) === AGENT_REVOKED,
  };
}

export type RegistrationProblem = "not_registered" | "owner_mismatch" | "not_a_buyer" | "revoked" | "policy_hash_mismatch";

/** What is wrong with a registration for an agent that should belong to `owner` and run under `policyHash`; null when nothing is. */
export function registrationProblem(r: AgentRegistration | null, want: { agent: string; owner: string; policyHash: string }): RegistrationProblem | null {
  if (!r || r.agent !== want.agent) return "not_registered";
  if (r.owner !== want.owner) return "owner_mismatch";
  if (r.role !== AGENT_ROLE || r.agentKey !== want.agent) return "not_a_buyer";
  if (r.revoked) return "revoked";
  if (r.policyHash !== want.policyHash) return "policy_hash_mismatch";
  return null;
}
