/**
 * Agents on chain (docs/agent-wallets.md, "On chain"): the gateway's side of a buyer agent's registration on the Solana
 * Agent Registry (8004). It builds the owner's transactions, reads a registration back, and refuses a registered
 * agent whose rules here are not the rules its owner signed there. Devnet and localnet only.
 *
 * CUSP never signs any of these: the owner's wallet does, and the agent's own key co-signs its registration.
 */
import {
  mainnetProblem,
  parseRegistration,
  policyHash,
  registerBuyerAgent,
  registrationAccounts,
  registrationProblem,
  registryCollection,
  registryRootConfig,
  revokeAgentIx,
  updatePolicyHashIx,
  type AgentRegistration,
  type RegistrationProblem,
} from "@cusp/sdk/agent-onchain";
import type { Ix } from "@cusp/sdk/provider-tx";

import { unsignedTransaction } from "../account-channels";
import type { Env } from "../env";
import { ApiError } from "../errors";
import type { Later } from "../cache";
import { BoundedCache } from "../http";
import { JsonRpc, type SolanaRpc } from "../payments/solana";
import { AGENTS_PAGE, policyView, type KeyPolicy } from "./policy";

export const hashOfPolicy = (p: KeyPolicy): string => policyHash(policyView(p));

export const agentPage = (agent: string) => `${AGENTS_PAGE}/${agent}`;
export const agentCardUrl = (base: string, agent: string) => `${base.replace(/\/$/, "")}/v1/agents/${agent}/card.json`;

// ---------------------------------------------------------------- the RPC, never mainnet

export type RegistryRpc = Pick<SolanaRpc, "getMultipleAccounts" | "getAccountInfo" | "getLatestBlockhash">;
type GenesisRpc = RegistryRpc & { call<T>(method: string, params: unknown[]): Promise<T> };

const mainnetRefused = (why: string) => new ApiError(403, "permission_error", "mainnet_refused", `agents cannot be registered on mainnet: ${why}`);
/** RPC URLs whose genesis hash was read and is not mainnet's. */
const notMainnet = new Set<string>();

/** Throws unless `rpc` is devnet or a local validator, as the provider side does (gateway/src/agent-registry/client.ts). */
export async function assertNotMainnet(rpc: GenesisRpc, url: string, cluster?: string): Promise<void> {
  if (cluster && /mainnet/i.test(cluster)) throw mainnetRefused(`this gateway runs on ${cluster}`);
  const byUrl = mainnetProblem(url, null);
  if (byUrl) throw mainnetRefused(byUrl);
  if (notMainnet.has(url)) return;
  const why = mainnetProblem(url, await rpc.call<string>("getGenesisHash", []));
  if (why) throw mainnetRefused(why);
  notMainnet.add(url);
}

/** The RPC for registry reads and transactions. `retries` is low where a buyer is waiting for an answer. */
export async function registryRpc(env: Env, retries = 3): Promise<JsonRpc> {
  const url = (env as { SOLANA_RPC_URL?: string }).SOLANA_RPC_URL;
  if (!url) throw new ApiError(503, "server_error", "onchain_unavailable", "this gateway has no Solana RPC, so agents cannot be registered on chain here");
  const rpc = new JsonRpc(url, { retries });
  await assertNotMainnet(rpc, url, env.CLUSTER);
  return rpc;
}

// ---------------------------------------------------------------- the owner's transactions

export interface OwnerTransaction {
  /** Base64, unsigned: the owner's wallet pays the fee. */
  transaction: string;
  /** Every key that must sign, the owner's first. */
  signers: string[];
  lastValidBlockHeight: number;
}

async function forOwner(rpc: RegistryRpc, owner: string, ixs: Ix[]): Promise<OwnerTransaction> {
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
  return { ...unsignedTransaction(owner, ixs, blockhash), lastValidBlockHeight };
}

/** Register the agent with its role, key, policy hash and links. The owner's wallet and the agent's key both sign. */
export async function buildRegister(rpc: RegistryRpc, o: { agent: string; owner: string; policy: KeyPolicy; apiUrl: string }) {
  const root = await rpc.getAccountInfo(registryRootConfig());
  const hash = hashOfPolicy(o.policy);
  const ixs = registerBuyerAgent({ agent: o.agent, owner: o.owner, collection: registryCollection(root?.data ?? null), policyHash: hash, uri: agentCardUrl(o.apiUrl, o.agent), link: agentPage(o.agent) });
  return { ...(await forOwner(rpc, o.owner, ixs)), policy_hash: hash };
}

export async function buildPolicyUpdate(rpc: RegistryRpc, o: { agent: string; owner: string; policy: KeyPolicy }) {
  const hash = hashOfPolicy(o.policy);
  return { ...(await forOwner(rpc, o.owner, [updatePolicyHashIx({ agent: o.agent, owner: o.owner, policyHash: hash })])), policy_hash: hash };
}

export const buildRevoke = (rpc: RegistryRpc, o: { agent: string; owner: string }) => forOwner(rpc, o.owner, [revokeAgentIx(o)]);

// ---------------------------------------------------------------- reading it back

export async function readRegistration(rpc: Pick<SolanaRpc, "getMultipleAccounts">, agent: string): Promise<AgentRegistration | null> {
  const accounts = await rpc.getMultipleAccounts(registrationAccounts(agent));
  return parseRegistration(agent, accounts.map((a) => a?.data ?? null));
}

/** A reading serves requests for this long; a refusal is always checked against a new one. */
export const READING_MS = 60_000;
/** While Solana does not answer, the last reading keeps serving for this long, and then the agent is refused. */
export const READING_STALE_MS = 10 * 60_000;

export interface Reading {
  registration: AgentRegistration | null;
  at: number;
}

/** Registrations as this isolate last read them. */
export class RegistrationReader {
  private readonly cache = new BoundedCache<Reading>(10_000);

  /** The agent's registration, at most `maxAgeMs` old, or an older one while the RPC is failing. */
  async get(agent: string, rpc: () => Promise<Pick<SolanaRpc, "getMultipleAccounts">>, maxAgeMs = READING_MS, now = Date.now()): Promise<Reading> {
    const last = this.cache.get(agent, now);
    if (last && now - last.at <= maxAgeMs) return last;
    try {
      const r = { registration: await readRegistration(await rpc(), agent), at: now };
      this.put(agent, r);
      return r;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (last) return last;
      throw new ApiError(503, "server_error", "chain_unavailable", "this agent is registered on Solana and its registration cannot be read right now, so nothing is spent; retry shortly", { rule: "registration", retry_after_s: 15 });
    }
  }

  private readonly refreshing = new Set<string>();

  /** Read the registration again behind a request once `r` is past half its life, so the next one does not wait for Solana. */
  refreshAhead(agent: string, r: Reading, rpc: () => Promise<Pick<SolanaRpc, "getMultipleAccounts">>, later: Later, now = Date.now()): void {
    if (now - r.at <= READING_MS / 2 || this.refreshing.has(agent)) return;
    this.refreshing.add(agent);
    later(this.get(agent, rpc, READING_MS / 2, now).catch(() => undefined).finally(() => this.refreshing.delete(agent)));
  }

  put(agent: string, r: Reading): void {
    this.cache.set(agent, r, READING_STALE_MS, r.at);
  }

  clear(): void {
    this.cache.clear();
  }
}

// ---------------------------------------------------------------- refusals

const REFUSALS: Record<RegistrationProblem, { status: number; code: string; say: string }> = {
  not_registered: { status: 403, code: "agent_not_registered", say: "this agent is not in the Solana Agent Registry. Its owner can register it on" },
  owner_mismatch: { status: 403, code: "agent_owner_mismatch", say: "this agent's registration on Solana belongs to another wallet than its owner here. See" },
  not_a_buyer: { status: 403, code: "agent_not_registered", say: "this agent's registration on Solana does not name it a buyer with this key. Its owner can register it on" },
  revoked: { status: 401, code: "agent_revoked", say: "the owner revoked this agent on Solana; it cannot be used again. See" },
  policy_hash_mismatch: { status: 403, code: "policy_hash_mismatch", say: "this agent's rules here are not the rules its owner signed on Solana, so nothing is spent. The owner can sign the current rules on" },
};

export function registrationError(problem: RegistrationProblem, r: AgentRegistration | null, wantHash: string): ApiError {
  const { status, code, say } = REFUSALS[problem];
  const hashes = problem === "policy_hash_mismatch" ? { policy_hash: wantHash, onchain_policy_hash: r?.policyHash ?? null } : {};
  return new ApiError(status, status === 401 ? "authentication_error" : "permission_error", code, `${say} ${AGENTS_PAGE}`, { rule: problem === "revoked" ? "revoked" : problem === "policy_hash_mismatch" ? "policy_hash" : "registration", ...hashes });
}

/** What a chat request needs to know about a registered agent. */
export interface RegisteredKey {
  account: string;
  agentKey: string | null;
  policy: KeyPolicy;
}

/**
 * Hold a registered agent to its registration: in the registry, owned by the account, not revoked, and with the hash of
 * the rules it runs under. Before refusing, both sides are read again, because the owner may have changed the rules
 * and signed them a moment ago while this isolate still holds the old ones. Returns the key to run the request under.
 */
export async function checkRegistration<K extends RegisteredKey>(key: K, d: { reader: RegistrationReader; rpc: () => Promise<Pick<SolanaRpc, "getMultipleAccounts">>; fresh: () => Promise<K | null>; now?: number; later?: Later }): Promise<K> {
  const agent = key.agentKey;
  if (!agent) return key;
  const problemOf = (k: K, r: AgentRegistration | null) => registrationProblem(r, { agent, owner: k.account, policyHash: hashOfPolicy(k.policy) });
  const first = await d.reader.get(agent, d.rpc, READING_MS, d.now);
  if (d.later) d.reader.refreshAhead(agent, first, d.rpc, d.later, d.now);
  if (!problemOf(key, first.registration)) return key;
  const [again, latest] = await Promise.all([d.reader.get(agent, d.rpc, 0, d.now), d.fresh()]);
  const k = latest ?? key;
  const problem = problemOf(k, again.registration);
  if (problem) throw registrationError(problem, again.registration, hashOfPolicy(k.policy));
  return k;
}
