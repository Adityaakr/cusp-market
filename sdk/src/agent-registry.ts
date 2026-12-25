/**
 * CUSP providers on the Solana Agent Registry (8004 on Solana, github.com/QuantuLabs/8004-solana), without the
 * registry SDK: the parts the gateway, the site and the tests share.
 *
 * - The provider card: what a provider declares about itself, stored as 8004 metadata entries under `cusp.*` keys.
 *   Anyone who owns the agent can write these, so they are always self-reported.
 * - Outcomes: what CUSP saw happen (receipts that verified, a spot settlement, a settled miss), turned into 8004
 *   feedback written by a CUSP attestor key. The feedback commits to the outcome's canonical JSON through
 *   `feedback_file_hash`, so anyone holding the outcome can check the on-chain record against it.
 * - Reading: the registry's `NewFeedback` / `FeedbackRevoked` events decoded from transaction logs, counted only when
 *   the 8004 program itself emitted them and the client is a CUSP attestor key. ATOM's aggregate (any reviewer) is
 *   reported apart from CUSP's own attestations.
 *
 * Pinned against agent-registry-8004 0.5.2 (QuantuLabs/8004-solana@6b344c9) and the 8004-solana 0.8.5 TypeScript SDK
 * (QuantuLabs/8004-solana-ts@67a896a). Devnet and localnet only: CUSP does not write to the mainnet registry.
 */
import { sha256 } from "@noble/hashes/sha256";
import { PublicKey } from "@solana/web3.js";

import { REGISTRY_LIMITS } from "./agent-onchain";
import { sha256Hex } from "./crypto";
import { canonicalJson, verifyReceipt, type ReceiptExpectations, type SignedReceipt } from "./receipt";
import { FEEDBACK_TAGS, type AttestedSummary } from "./registry-events";

export * from "./registry-events";
export {
  AGENT_REGISTRY_8004_DEVNET,
  AGENT_REGISTRY_8004_MAINNET,
  ATOM_ENGINE_DEVNET,
  ATOM_ENGINE_MAINNET,
  MAINNET_GENESIS_HASH,
  REGISTRY_LIMITS,
} from "./agent-onchain";

const utf8 = (s: string) => new TextEncoder().encode(s).length;

// ---------------------------------------------------------------------------------------------------------------
// Provider card (self-reported)
// ---------------------------------------------------------------------------------------------------------------

export type CuspLane = "spot" | "block";
/** Verification tiers as the plan names them; which ones CUSP checks is the open K13 decision. */
export type CuspTier = "T0" | "T1" | "T2" | "T3";

export interface ProviderCard {
  /** The provider's CUSP account (PDA on the CUSP program), base58. */
  cuspProvider: string;
  /** OpenAI-compatible endpoint the provider serves. */
  endpoint: string;
  models: string[];
  lanes: CuspLane[];
  /** The tier the provider claims. CUSP's attested tier comes from its own feedback, never from this. */
  tier: CuspTier;
}

/** Metadata keys, all under `cusp.` so they cannot collide with other 8004 conventions. */
export const CARD_KEYS = {
  cuspProvider: "cusp.provider",
  endpoint: "cusp.endpoint",
  models: "cusp.models",
  lanes: "cusp.lanes",
  tier: "cusp.tier",
} as const;

const LANES: readonly CuspLane[] = ["spot", "block"];
const TIERS: readonly CuspTier[] = ["T0", "T1", "T2", "T3"];

/** The card as 8004 metadata entries, checked against the registry's key and value limits. */
export function cardEntries(card: ProviderCard): [key: string, value: string][] {
  new PublicKey(card.cuspProvider); // throws on a malformed address
  if (!/^https?:\/\//.test(card.endpoint)) throw new Error(`endpoint must be http(s): ${card.endpoint}`);
  if (card.models.length === 0) throw new Error("a provider card lists at least one model");
  for (const m of card.models) if (!m || m.includes(",")) throw new Error(`model ids cannot be empty or contain commas: ${m}`);
  for (const l of card.lanes) if (!LANES.includes(l)) throw new Error(`unknown lane ${l}`);
  if (!TIERS.includes(card.tier)) throw new Error(`unknown tier ${card.tier}`);
  const entries: [string, string][] = [
    [CARD_KEYS.cuspProvider, card.cuspProvider],
    [CARD_KEYS.endpoint, card.endpoint],
    [CARD_KEYS.models, card.models.join(",")],
    [CARD_KEYS.lanes, card.lanes.join(",")],
    [CARD_KEYS.tier, card.tier],
  ];
  for (const [k, v] of entries) {
    if (utf8(k) > REGISTRY_LIMITS.key) throw new Error(`metadata key ${k} is over ${REGISTRY_LIMITS.key} bytes`);
    if (utf8(v) > REGISTRY_LIMITS.value) throw new Error(`metadata ${k} is ${utf8(v)} bytes; the registry allows ${REGISTRY_LIMITS.value}`);
  }
  return entries;
}

/** Reads a card back from metadata entries. Unknown or malformed values are dropped, never guessed. */
export function parseCard(entries: Record<string, string | null | undefined>): Partial<ProviderCard> {
  const out: Partial<ProviderCard> = {};
  const get = (k: string) => {
    const v = entries[k];
    return typeof v === "string" && v.length > 0 ? v : undefined;
  };
  const provider = get(CARD_KEYS.cuspProvider);
  if (provider) {
    try {
      out.cuspProvider = new PublicKey(provider).toBase58();
    } catch {
      /* not an address: leave it out */
    }
  }
  const endpoint = get(CARD_KEYS.endpoint);
  if (endpoint && /^https?:\/\//.test(endpoint)) out.endpoint = endpoint;
  const models = get(CARD_KEYS.models);
  if (models) out.models = models.split(",").filter(Boolean);
  const lanes = get(CARD_KEYS.lanes);
  if (lanes) out.lanes = lanes.split(",").filter((l): l is CuspLane => (LANES as readonly string[]).includes(l));
  const tier = get(CARD_KEYS.tier);
  if (tier && (TIERS as readonly string[]).includes(tier)) out.tier = tier as CuspTier;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Outcomes -> feedback (CUSP-attested)
// ---------------------------------------------------------------------------------------------------------------

/** Something CUSP saw happen with a provider, from its own records. Amounts are USDC base units (6 decimals). */
export type CuspOutcome =
  | {
      kind: "delivery";
      lane: CuspLane;
      cuspProvider: string;
      /** Unix seconds; the window the receipts cover. */
      from: number;
      to: number;
      /** Tokens the buyers paid for in the window. */
      tokensOwed: number;
      /** Tokens covered by receipts that verified (signature, registered signer, request and response). */
      tokensDelivered: number;
      /** sha256 hex of each counted signed receipt's canonical JSON. */
      receipts: string[];
    }
  | {
      kind: "settlement";
      lane: "spot";
      cuspProvider: string;
      /** Payment channel the settlement advanced. */
      channel: string;
      amount: string;
      /** The settle / distribute transaction. */
      signature: string;
      at: number;
    }
  | {
      kind: "miss";
      lane: "block";
      cuspProvider: string;
      block: string;
      /** Refunded to buyers from escrow. */
      refund: string;
      /** Paid from the provider's bond. */
      penalty: string;
      signature: string;
      at: number;
    }
  | {
      /** A provider this one invited finished probation and served real buyers. `cuspProvider` is the inviter. */
      kind: "referral";
      lane: "spot";
      cuspProvider: string;
      invited: string;
      /** Correct requests from real buyers the invited provider had to serve for the referral to count. */
      correctRequests: number;
      /** Unix seconds when it counted. */
      at: number;
    };

/**
 * A delivery outcome from the receipts CUSP holds for a window. A receipt counts only when it verifies against the
 * provider's registered receipt signers (and the reference weights, when given); the rest are reported back unused.
 */
export function deliveryOutcome(args: {
  lane: CuspLane;
  cuspProvider: string;
  from: number;
  to: number;
  tokensOwed: number;
  receipts: readonly SignedReceipt[];
  expect: Pick<ReceiptExpectations, "receiptSigners" | "weightsHash">;
}): { outcome: CuspOutcome; rejected: SignedReceipt[] } {
  if (!args.expect.receiptSigners?.length) throw new Error("delivery outcomes need the provider's registered receipt signers");
  const counted: SignedReceipt[] = [];
  const rejected: SignedReceipt[] = [];
  for (const r of args.receipts) {
    const ok = r.receipt.provider === args.cuspProvider && verifyReceipt(r, args.expect).ok;
    (ok ? counted : rejected).push(r);
  }
  const delivered = Math.min(
    args.tokensOwed,
    counted.reduce((n, r) => n + r.receipt.totalTokens, 0),
  );
  return {
    outcome: {
      kind: "delivery",
      lane: args.lane,
      cuspProvider: args.cuspProvider,
      from: args.from,
      to: args.to,
      tokensOwed: args.tokensOwed,
      tokensDelivered: delivered,
      receipts: counted.map((r) => sha256Hex(canonicalJson(r))),
    },
    rejected,
  };
}

export const laneTag = (lane: CuspLane) => `cusp.${lane}`;

/** What `giveFeedback` takes, in the registry's own terms. */
export interface FeedbackPlan {
  value: bigint;
  valueDecimals: number;
  /** 0-100, or undefined so ATOM does not score it (settled volume is not a quality signal). */
  score?: number;
  tag1: string;
  tag2: string;
  endpoint: string;
  feedbackUri: string;
  /** sha256 of the outcome's canonical JSON. */
  feedbackFileHash: Uint8Array;
}

/** The bytes an outcome's feedback commits to. Publish exactly these; never re-serialize to verify. */
export function outcomeBytes(o: CuspOutcome): Uint8Array {
  return new TextEncoder().encode(canonicalJson(o));
}

export function outcomeHash(o: CuspOutcome): string {
  return sha256Hex(outcomeBytes(o));
}

/** The feedback URI: names the outcome by hash, resolvable at the gateway that wrote it when one is given. */
export function outcomeUri(o: CuspOutcome, gatewayBase?: string): string {
  const h = outcomeHash(o);
  return gatewayBase ? `${gatewayBase.replace(/\/$/, "")}/cusp/outcomes/${h}.json` : `cusp:outcome:sha256:${h}`;
}

const bigintOf = (s: string, what: string): bigint => {
  if (!/^\d+$/.test(s)) throw new Error(`${what} must be a non-negative integer string of base units`);
  return BigInt(s);
};

/**
 * Maps an outcome to the feedback CUSP's attestor writes for it.
 * - delivery: `successRate` = tokens delivered / owed, as a percentage with two decimals; score = the same, rounded.
 * - settlement: `revenues` = USDC settled, six decimals; no score.
 * - miss: `cusp.miss` = USDC refunded, six decimals; score 0.
 * - referral: `cusp.referral` = 1, one provider referred who graduated; no score, so it never lifts a quality rating.
 */
export function feedbackFor(o: CuspOutcome, endpoint: string, gatewayBase?: string): FeedbackPlan {
  if (utf8(endpoint) > REGISTRY_LIMITS.endpoint) throw new Error("endpoint is over the registry's 250 bytes");
  const base = { tag2: laneTag(o.lane), endpoint, feedbackUri: outcomeUri(o, gatewayBase), feedbackFileHash: sha256(outcomeBytes(o)) };
  if (utf8(base.feedbackUri) > REGISTRY_LIMITS.uri) throw new Error("feedback URI is over the registry's 250 bytes");
  switch (o.kind) {
    case "delivery": {
      if (!(o.tokensOwed > 0)) throw new Error("a delivery outcome needs tokens owed");
      if (o.tokensDelivered < 0 || o.tokensDelivered > o.tokensOwed) throw new Error("tokens delivered must be within 0..owed");
      if (o.to < o.from) throw new Error("window ends before it starts");
      const bps = Math.floor((o.tokensDelivered * 10_000) / o.tokensOwed);
      return { ...base, tag1: FEEDBACK_TAGS.delivery, value: BigInt(bps), valueDecimals: 2, score: Math.round(bps / 100) };
    }
    case "settlement":
      return { ...base, tag1: FEEDBACK_TAGS.settlement, value: bigintOf(o.amount, "amount"), valueDecimals: 6 };
    case "miss":
      bigintOf(o.penalty, "penalty");
      return { ...base, tag1: FEEDBACK_TAGS.miss, value: bigintOf(o.refund, "refund"), valueDecimals: 6, score: 0 };
    case "referral":
      if (o.invited === o.cuspProvider) throw new Error("a provider cannot refer itself");
      return { ...base, tag1: FEEDBACK_TAGS.referral, value: 1n, valueDecimals: 0 };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Reading (what the trust page gets)
// ---------------------------------------------------------------------------------------------------------------

/** ATOM's aggregate over every reviewer, CUSP or not. */
export interface AtomSummary {
  /** 0 Unrated, 1 Bronze, 2 Silver, 3 Gold, 4 Platinum. */
  trustTier: number;
  /** 0-100. */
  qualityScore: number;
  /** 0-100. */
  confidence: number;
  feedbackCount: number;
  /** Estimated distinct reviewers (HyperLogLog). */
  uniqueClients: number;
}

/**
 * One provider's 8004 identity and reputation, as plain JSON for the provider trust page.
 * `attested` counts only CUSP attestor feedback; `atom` and `others` are the open registry's view.
 */
export interface AgentRegistryReading {
  cluster: "devnet" | "localnet";
  registryProgram: string;
  /** The agent's id: its Metaplex Core asset. */
  asset: string;
  owner: string;
  agentUri: string;
  /** True when the 8004 agent's owner is the CUSP provider account's owner (checked against the CUSP program). */
  ownerMatchesProvider: boolean | null;
  /** True when the 8004 agent wallet is one of the provider's registered receipt signers. */
  walletIsReceiptSigner: boolean | null;
  /** The provider card as declared in metadata. */
  declared: Partial<ProviderCard>;
  attested: AttestedSummary;
  atom: AtomSummary | null;
  /** Feedback from keys that are not CUSP attestors: open reviews, unverified by CUSP. */
  others: { count: number; clients: number };
  /** Unix ms. */
  readAt: number;
}
