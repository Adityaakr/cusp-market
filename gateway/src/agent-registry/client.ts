/**
 * The gateway's side of the Solana Agent Registry (8004 on Solana) through the pinned 8004-solana SDK (0.8.5):
 * register a provider as an agent, write CUSP outcomes as feedback from an attestor key, and read identity and
 * reputation back as an `AgentRegistryReading` for the provider trust page.
 *
 * Devnet and localnet only. Every client checks the RPC's genesis hash before its first write or read and refuses
 * mainnet-beta, whatever URL it was given.
 */
import { Connection, Keypair, PublicKey, type ConfirmedSignatureInfo } from "@solana/web3.js";
import { SolanaSDK } from "8004-solana";
import {
  AGENT_REGISTRY_8004_DEVNET,
  ATOM_ENGINE_DEVNET,
  CARD_KEYS,
  cardEntries,
  feedbackFor,
  MAINNET_GENESIS_HASH,
  parseCard,
  registryEventsFromLogs,
  summarizeFeedback,
  type AgentRegistryReading,
  type CuspOutcome,
  type FeedbackPlan,
  type ProviderCard,
  type RegistryEvent,
} from "@cusp/sdk/agent-registry";
import { agentAccount, parseRegistration } from "@cusp/sdk/agent-onchain";

export type RegistryCluster = "devnet" | "localnet";

export interface RegistryClientOptions {
  cluster: RegistryCluster;
  rpcUrl: string;
  /** Program ids; default to the devnet deployment, which the localnet harness loads at the same addresses. */
  registryProgram?: string;
  atomProgram?: string;
}

export class MainnetRefused extends Error {
  constructor(why: string) {
    super(`refusing to use the Solana Agent Registry on mainnet: ${why}`);
  }
}

/** Throws unless the RPC is devnet or a local validator. */
export async function assertNotMainnet(connection: Connection, rpcUrl: string): Promise<string> {
  if (/mainnet/i.test(rpcUrl)) throw new MainnetRefused(`RPC URL ${rpcUrl}`);
  const genesis = await connection.getGenesisHash();
  if (genesis === MAINNET_GENESIS_HASH) throw new MainnetRefused(`genesis hash ${genesis}`);
  return genesis;
}

/** Retries a read that a public RPC refused for rate (HTTP 429), backing off 0.5 s, 1 s, 2 s, ... up to `tries`. */
export async function withRetry<T>(read: () => Promise<T>, tries = 7, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await read();
    } catch (e) {
      if (i + 1 >= tries || !/429|too many requests/i.test((e as Error).message)) throw e;
      await sleep(500 * 2 ** i);
    }
  }
}

export interface Registered {
  asset: string;
  signatures: { register: string; metadata: Record<string, string>; wallet?: string };
}

export interface Written {
  signature: string;
  plan: FeedbackPlan;
  feedbackIndex: bigint | null;
}

export class AgentRegistryClient {
  readonly connection: Connection;
  readonly registryProgram: string;
  readonly atomProgram: string;
  private checked: Promise<string> | null = null;

  constructor(readonly opts: RegistryClientOptions) {
    if ((opts.cluster as string) === "mainnet-beta") throw new MainnetRefused("cluster mainnet-beta");
    this.connection = new Connection(opts.rpcUrl, "confirmed");
    this.registryProgram = opts.registryProgram ?? AGENT_REGISTRY_8004_DEVNET;
    this.atomProgram = opts.atomProgram ?? ATOM_ENGINE_DEVNET;
  }

  /** Genesis check, once per client. */
  guard(): Promise<string> {
    this.checked ??= assertNotMainnet(this.connection, this.opts.rpcUrl);
    return this.checked;
  }

  /** An 8004 SDK bound to one signer (or none, for reads). Reads go to the chain, never to an indexer. */
  sdk(signer?: Keypair): SolanaSDK {
    return new SolanaSDK({
      cluster: this.opts.cluster,
      rpcUrl: this.opts.rpcUrl,
      signer,
      useIndexer: false,
      forceOnChain: true,
      programIds: { agentRegistry: this.registryProgram, atomEngine: this.atomProgram },
    });
  }

  /**
   * Registers the provider as an agent with ATOM on, writes its card as metadata, and, when given, sets the agent
   * wallet to one of the provider's receipt keys (the 8004 SDK makes that key sign, proving the provider holds it).
   */
  async registerProvider(owner: Keypair, card: ProviderCard, agentUri: string, receiptKey?: Keypair): Promise<Registered> {
    await this.guard();
    const entries = cardEntries(card);
    const sdk = this.sdk(owner);
    const reg = (await sdk.registerAgent(agentUri, { atomEnabled: true })) as { signature: string; success: boolean; error?: string; asset?: PublicKey };
    if (!reg.success || !reg.asset) throw new Error(`registerAgent failed: ${reg.error ?? "no asset returned"}`);
    const asset = reg.asset;
    const metadata: Record<string, string> = {};
    for (const [k, v] of entries) {
      const r = (await sdk.setMetadata(asset, k, v)) as { signature: string; success: boolean; error?: string };
      if (!r.success) throw new Error(`setMetadata ${k} failed: ${r.error}`);
      metadata[k] = r.signature;
    }
    let wallet: string | undefined;
    if (receiptKey) {
      const r = await sdk.setAgentWallet(asset, receiptKey);
      if (!("success" in r) || !r.success) throw new Error(`setAgentWallet failed: ${"error" in r ? r.error : "prepared only"}`);
      wallet = r.signature;
    }
    return { asset: asset.toBase58(), signatures: { register: reg.signature, metadata, wallet } };
  }

  /** Writes a prepared feedback plan (a mirrored score, for one) signed by a CUSP attestor key. */
  async writePlan(attestor: Keypair, asset: string, plan: FeedbackPlan): Promise<Written> {
    await this.guard();
    const r = (await this.sdk(attestor).giveFeedback(new PublicKey(asset), {
      value: plan.value,
      valueDecimals: plan.valueDecimals,
      score: plan.score,
      tag1: plan.tag1,
      tag2: plan.tag2,
      endpoint: plan.endpoint,
      feedbackUri: plan.feedbackUri,
      feedbackFileHash: Buffer.from(plan.feedbackFileHash),
    })) as { signature: string; success: boolean; error?: string; feedbackIndex?: bigint };
    if (!r.success) throw new Error(`giveFeedback failed: ${r.error}`);
    return { signature: r.signature, plan, feedbackIndex: r.feedbackIndex ?? null };
  }

  /** Writes one outcome as feedback signed by a CUSP attestor key. */
  async writeOutcome(attestor: Keypair, asset: string, outcome: CuspOutcome, endpoint: string, gatewayBase?: string): Promise<Written> {
    await this.guard();
    const plan = feedbackFor(outcome, endpoint, gatewayBase);
    const r = (await this.sdk(attestor).giveFeedback(new PublicKey(asset), {
      value: plan.value,
      valueDecimals: plan.valueDecimals,
      score: plan.score,
      tag1: plan.tag1,
      tag2: plan.tag2,
      endpoint: plan.endpoint,
      feedbackUri: plan.feedbackUri,
      feedbackFileHash: Buffer.from(plan.feedbackFileHash),
    })) as { signature: string; success: boolean; error?: string; feedbackIndex?: bigint };
    if (!r.success) throw new Error(`giveFeedback failed: ${r.error}`);
    return { signature: r.signature, plan, feedbackIndex: r.feedbackIndex ?? null };
  }

  /** The wallet that owns an entry now, or null when there is no entry at this address. */
  async ownerOf(asset: string): Promise<string | null> {
    await this.guard();
    const a = await withRetry(() => this.connection.getAccountInfo(new PublicKey(agentAccount(asset, this.registryProgram)), "confirmed"));
    return a && a.owner.toBase58() === this.registryProgram ? (parseRegistration(asset, [a.data])?.owner ?? null) : null;
  }

  /** Feedback and revocation events for one agent, from the transactions that touched its asset. */
  async events(asset: string, limit = 1000): Promise<RegistryEvent[]> {
    await this.guard();
    const sigs: ConfirmedSignatureInfo[] = [];
    let before: string | undefined;
    while (sigs.length < limit) {
      const page = await withRetry(() => this.connection.getSignaturesForAddress(new PublicKey(asset), { before, limit: Math.min(1000, limit - sigs.length) }));
      sigs.push(...page);
      if (page.length === 0 || page.length < 1000) break;
      before = page[page.length - 1].signature;
    }
    const ok = sigs.filter((s) => s.err === null).map((s) => s.signature);
    const out: RegistryEvent[] = [];
    // One transaction per call: public RPCs (devnet's included) rate-limit batched getTransactions.
    for (const sig of ok) {
      const tx = await withRetry(() => this.connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }));
      if (!tx || tx.meta?.err || !tx.meta?.logMessages) continue;
      out.push(...registryEventsFromLogs(tx.meta.logMessages, this.registryProgram));
    }
    return out;
  }

  /**
   * Identity and reputation for one agent. `attestors` are CUSP's attestor keys: only their feedback counts as
   * attested. `provider` is the CUSP provider account as read from the CUSP program, for the owner and receipt-key
   * cross-checks; without it those checks are null (not run), never true.
   */
  async read(asset: string, attestors: readonly string[], provider?: { owner: string; receiptSigners: string[] }): Promise<AgentRegistryReading> {
    await this.guard();
    const sdk = this.sdk();
    const key = new PublicKey(asset);
    const agent = await sdk.loadAgent(key);
    if (!agent) throw new Error(`no 8004 agent at ${asset} on ${this.opts.cluster}`);
    const owner = agent.getOwnerPublicKey().toBase58();
    const wallet = agent.getAgentWalletPublicKey()?.toBase58() ?? null;
    const meta: Record<string, string | null> = {};
    for (const k of Object.values(CARD_KEYS)) meta[k] = await sdk.getMetadata(key, k).catch(() => null);
    const atom = await sdk.getAtomStats(key).catch(() => null);
    const { attested, others } = summarizeFeedback(asset, await this.events(asset), attestors);
    return {
      cluster: this.opts.cluster,
      registryProgram: this.registryProgram,
      asset,
      owner,
      agentUri: agent.agent_uri,
      ownerMatchesProvider: provider ? provider.owner === owner : null,
      walletIsReceiptSigner: provider ? wallet !== null && provider.receiptSigners.includes(wallet) : null,
      declared: parseCard(meta),
      attested,
      atom: atom
        ? {
            trustTier: atom.getTrustTier(),
            qualityScore: atom.getQualityPercent(),
            confidence: atom.getConfidencePercent(),
            feedbackCount: Number(atom.feedback_count),
            uniqueClients: atom.estimateUniqueClients(),
          }
        : null,
      others,
      readAt: Date.now(),
    };
  }
}
