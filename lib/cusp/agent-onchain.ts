/**
 * An agent on chain, in the browser (docs/agent-wallets.md, "On chain"): the agent's own key, the owner's
 * transactions as the gateway builds them, and the check of an agent's registry entry against its rules, read from
 * Solana and not from the gateway.
 */
import { PublicKey, Transaction } from "@solana/web3.js";
import { AGENT_REGISTRY_8004_DEVNET, parseRegistration, policyHash, registrationAccounts, registrationProblem, type AgentPolicy, type AgentRegistration, type RegistrationProblem } from "@cusp/sdk/agent-onchain";
import type { ApiAgentTx, ApiKeyRow } from "./api-types";
import { generateKeypair, sign, type KeyPair } from "./crypto";
import { ATA_PROGRAM, TOKEN_PROGRAM, withSyncSerialize } from "./deposit";
import { onboardingMessage } from "./onboarding";
import { readAccounts } from "./onchain";

/** The agent's own ed25519 key, made in this browser: its address in the registry, and what it signs requests with. */
export const newAgentKey = (): KeyPair => generateKeypair();

/** The key as a Solana keypair file: a JSON array of 64 bytes, what solana-keygen, the CUSP SDK and MCP server read. */
export const keyFile = (k: KeyPair): string => JSON.stringify([...k.secret, ...k.publicKey]);

const PROGRAMS = {
  registry: [AGENT_REGISTRY_8004_DEVNET],
  channel: ["CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX", TOKEN_PROGRAM.toBase58(), ATA_PROGRAM.toBase58()],
};
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

/**
 * The gateway's transaction, ready for the owner's wallet. It must be paid by that wallet and call only the program it
 * is for. The agent's key signs first when it is needed: a wallet leaves a transaction that carries a signature as is.
 */
export function agentTransaction(t: ApiAgentTx, wallet: string, kind: keyof typeof PROGRAMS, agent?: KeyPair): Transaction {
  const tx = Transaction.from(Uint8Array.from(atob(t.transaction), (c) => c.charCodeAt(0)));
  if (tx.feePayer?.toBase58() !== wallet) throw new Error("This transaction is for another wallet. Connect the wallet you signed in with.");
  if (tx.instructions.some((i) => ![...PROGRAMS[kind], COMPUTE_BUDGET].includes(i.programId.toBase58()))) throw new Error("This transaction calls a program it should not, so it was not sent to your wallet.");
  if (agent) tx.addSignature(new PublicKey(agent.address), sign(Uint8Array.from(tx.serializeMessage() as unknown as Uint8Array), agent.secret) as never);
  return withSyncSerialize(tx);
}

/** Plain words for what the gateway, the wallet or the network said. */
export function agentChainMessage(e: unknown): string {
  const x = (e ?? {}) as { code?: string; message?: string };
  switch (x.code) {
    case "already_registered":
    case "agent_key_taken":
      return "This agent key is already registered. Make a new one and try again.";
    case "agent_not_registered":
      return "The registration has not reached the gateway yet. Try again in a moment.";
    case "channels_unavailable":
      return "This gateway does not take on-chain budgets right now.";
    case "chain_unavailable":
    case "onchain_unavailable":
      return "Solana is not answering right now. Try again in a moment.";
    case "close_failed":
      return "The budget could not be closed right now. It is safe in its channel; try again in a few minutes.";
    case "channel_refused":
      return x.message ? `${x.message[0]!.toUpperCase()}${x.message.slice(1)}.` : "The network refused this. Nothing changed.";
  }
  return onboardingMessage(e);
}

/** An agent's registration in a word, with a tone from the shared status colours. */
export const ONCHAIN_TAG: Record<NonNullable<ApiKeyRow["onchain"]>["state"], { status: string; label: string }> = {
  active: { status: "active", label: "on chain" },
  policy_hash_mismatch: { status: "probation", label: "rules not signed" },
  revoked: { status: "unregistered", label: "revoked on chain" },
};

export interface ChainCheck {
  registration: AgentRegistration | null;
  /** The hash of the rules as the gateway shows them, computed here. */
  hash: string;
  problem: RegistrationProblem | null;
}

/** Hash the rules here, read the registry entry from Solana, and compare. */
export async function checkOnChain(o: { agent: string; owner: string; rules: AgentPolicy }, read: typeof readAccounts = readAccounts): Promise<ChainCheck> {
  const registration = parseRegistration(o.agent, await read(registrationAccounts(o.agent)));
  const hash = policyHash(o.rules);
  return { registration, hash, problem: registrationProblem(registration, { agent: o.agent, owner: o.owner, policyHash: hash }) };
}

/** What a check found, in words. */
export const CHECK_WORDS: Record<RegistrationProblem, string> = {
  not_registered: "Solana holds no registration for this agent.",
  owner_mismatch: "Solana names a different owner for this agent.",
  not_a_buyer: "The registry entry is not for a CUSP buyer agent.",
  revoked: "The owner revoked this agent on Solana.",
  policy_hash_mismatch: "The rules here are not the ones the owner signed, so CUSP refuses this agent's requests until the owner signs them.",
};
