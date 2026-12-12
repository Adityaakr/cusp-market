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

import { bytesToHex, sha256Hex } from "./crypto";
import { canonicalJson, verifyReceipt, type ReceiptExpectations, type SignedReceipt } from "./receipt";

/** agent-registry-8004 on devnet (identity + reputation). */
export const AGENT_REGISTRY_8004_DEVNET = "8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C";
/** The ATOM reputation engine on devnet, called by the registry through CPI on every feedback. */
export const ATOM_ENGINE_DEVNET = "AToMufS4QD6hEXvcvBDg9m1AHeCLpmZQsyfYa5h9MwAF";
/** The mainnet deployments, listed so tooling can refuse them: CUSP never writes there from this work. */
export const AGENT_REGISTRY_8004_MAINNET = "8oo4dC4JvBLwy5tGgiH3WwK4B9PWxL9Z4XjA2jzkQMbQ";
export const ATOM_ENGINE_MAINNET = "AToMw53aiPQ8j7iHVb4fGt6nzUNxUhcPc3tbPBZuzVVb";
/** Genesis hash of mainnet-beta; a connection that reports it is refused for writes. */
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

/** The registry's on-chain limits (identity/state.rs, reputation/instructions.rs). */
export const REGISTRY_LIMITS = { key: 32, value: 250, uri: 250, tag: 32, endpoint: 250 } as const;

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

/** Tags CUSP writes. tag1 follows the 8004 standard tags where one fits, so other 8004 readers score it too. */
export const FEEDBACK_TAGS = {
  delivery: "successRate",
  settlement: "revenues",
  miss: "cusp.miss",
} as const;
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
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Events from logs
// ---------------------------------------------------------------------------------------------------------------

const NEW_FEEDBACK = Uint8Array.from([14, 162, 58, 194, 131, 42, 11, 149]);
const FEEDBACK_REVOKED = Uint8Array.from([205, 16, 31, 94, 54, 101, 16, 199]);

export interface NewFeedbackEvent {
  kind: "feedback";
  asset: string;
  client: string;
  feedbackIndex: bigint;
  slot: bigint;
  value: bigint;
  valueDecimals: number;
  score: number | null;
  feedbackFileHash: string | null;
  sealHash: string;
  atomEnabled: boolean;
  newTrustTier: number;
  newQualityScore: number;
  newConfidence: number;
  newFeedbackCount: bigint;
  tag1: string;
  tag2: string;
  endpoint: string;
  feedbackUri: string;
}

export interface FeedbackRevokedEvent {
  kind: "revoked";
  asset: string;
  client: string;
  feedbackIndex: bigint;
  sealHash: string;
  slot: bigint;
}

export type RegistryEvent = NewFeedbackEvent | FeedbackRevokedEvent;

class Reader {
  at = 0;
  constructor(private readonly b: Uint8Array) {}
  private take(n: number): Uint8Array {
    if (this.at + n > this.b.length) throw new Error("event data is truncated");
    const out = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  private view(n: number) {
    const s = this.take(n);
    return new DataView(s.buffer, s.byteOffset, n);
  }
  pubkey = () => new PublicKey(this.take(32)).toBase58();
  bytes32 = () => bytesToHex(this.take(32));
  u8 = () => this.take(1)[0];
  bool = () => this.u8() !== 0;
  u16 = () => this.view(2).getUint16(0, true);
  u64 = () => this.view(8).getBigUint64(0, true);
  i128 = () => {
    const v = this.view(16);
    return (v.getBigInt64(8, true) << 64n) | v.getBigUint64(0, true);
  };
  string = () => {
    const n = this.view(4).getUint32(0, true);
    return new TextDecoder().decode(this.take(n));
  };
  option = <T>(f: () => T): T | null => (this.u8() === 0 ? null : f());
}

const startsWith = (b: Uint8Array, prefix: Uint8Array) => b.length >= prefix.length && prefix.every((x, i) => b[i] === x);

/** Decodes one `Program data:` payload, or returns null when it is not a feedback event. */
export function decodeRegistryEvent(data: Uint8Array): RegistryEvent | null {
  if (startsWith(data, NEW_FEEDBACK)) {
    const r = new Reader(data.subarray(8));
    const asset = r.pubkey();
    const client = r.pubkey();
    const feedbackIndex = r.u64();
    const slot = r.u64();
    const value = r.i128();
    const valueDecimals = r.u8();
    const score = r.option(r.u8);
    const feedbackFileHash = r.option(r.bytes32);
    const sealHash = r.bytes32();
    const atomEnabled = r.bool();
    const newTrustTier = r.u8();
    const newQualityScore = r.u16();
    const newConfidence = r.u16();
    r.u8(); // new_risk_score
    r.u8(); // new_diversity_ratio
    r.bool(); // is_unique_client
    r.bytes32(); // new_feedback_digest
    const newFeedbackCount = r.u64();
    const tag1 = r.string();
    const tag2 = r.string();
    const endpoint = r.string();
    const feedbackUri = r.string();
    return {
      kind: "feedback",
      asset,
      client,
      feedbackIndex,
      slot,
      value,
      valueDecimals,
      score,
      feedbackFileHash,
      sealHash,
      atomEnabled,
      newTrustTier,
      newQualityScore,
      newConfidence,
      newFeedbackCount,
      tag1,
      tag2,
      endpoint,
      feedbackUri,
    };
  }
  if (startsWith(data, FEEDBACK_REVOKED)) {
    const r = new Reader(data.subarray(8));
    const asset = r.pubkey();
    const client = r.pubkey();
    const feedbackIndex = r.u64();
    const sealHash = r.bytes32();
    const slot = r.u64();
    return { kind: "revoked", asset, client, feedbackIndex, sealHash, slot };
  }
  return null;
}

const INVOKE = /^Program (\w+) invoke \[\d+\]$/;
const EXIT = /^Program (\w+) (success|failed)/;
const DATA = "Program data: ";

function b64(s: string): Uint8Array {
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Feedback events in one successful transaction's logs. Only `Program data:` lines logged while the registry program
 * itself is executing count: another program in the same transaction can log identical bytes, and those are ignored.
 */
export function registryEventsFromLogs(logs: readonly string[], programId: string): RegistryEvent[] {
  const stack: string[] = [];
  const out: RegistryEvent[] = [];
  for (const line of logs) {
    const inv = INVOKE.exec(line);
    if (inv) {
      stack.push(inv[1]);
      continue;
    }
    const ex = EXIT.exec(line);
    if (ex) {
      if (stack[stack.length - 1] === ex[1]) stack.pop();
      continue;
    }
    if (line.startsWith(DATA) && stack[stack.length - 1] === programId) {
      let ev: RegistryEvent | null = null;
      try {
        ev = decodeRegistryEvent(b64(line.slice(DATA.length)));
      } catch {
        ev = null;
      }
      if (ev) out.push(ev);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading (what the trust page gets)
// ---------------------------------------------------------------------------------------------------------------

/** CUSP's own attestations about one agent, counted from the registry's events. */
export interface AttestedSummary {
  /** CUSP attestor keys whose feedback counted. */
  attestors: string[];
  /** Feedback records CUSP wrote and has not revoked. */
  count: number;
  revoked: number;
  /** Tokens delivered / owed over all delivery outcomes, 0..1; null when none was written. */
  deliveredShare: number | null;
  deliveryRecords: number;
  misses: number;
  /** USDC (whole units) settled over all settlement records. */
  settledUsdc: number;
  firstSlot: number | null;
  lastSlot: number | null;
}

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

/**
 * Splits an agent's feedback events into CUSP's attestations and everyone else's.
 * Revocations only cancel feedback from the same client and index.
 */
export function summarizeFeedback(asset: string, events: readonly RegistryEvent[], attestors: readonly string[]): { attested: AttestedSummary; others: { count: number; clients: number } } {
  const mine = new Set(attestors);
  const revoked = new Set(events.filter((e) => e.kind === "revoked" && e.asset === asset).map((e) => `${e.client}:${e.feedbackIndex}`));
  const fb = events.filter((e): e is NewFeedbackEvent => e.kind === "feedback" && e.asset === asset);
  const live = fb.filter((e) => !revoked.has(`${e.client}:${e.feedbackIndex}`));
  const ours = live.filter((e) => mine.has(e.client));
  const theirs = live.filter((e) => !mine.has(e.client));
  const deliveries = ours.filter((e) => e.tag1 === FEEDBACK_TAGS.delivery && e.tag2.startsWith("cusp."));
  // A delivery record carries the share, not the token counts, so the overall share is the mean of the records.
  const share = deliveries.length ? deliveries.reduce((n, e) => n + Number(e.value) / 10 ** e.valueDecimals / 100, 0) / deliveries.length : null;
  const settled = ours.filter((e) => e.tag1 === FEEDBACK_TAGS.settlement).reduce((n, e) => n + Number(e.value) / 10 ** e.valueDecimals, 0);
  const slots = ours.map((e) => Number(e.slot));
  return {
    attested: {
      attestors: [...mine],
      count: ours.length,
      revoked: fb.filter((e) => mine.has(e.client)).length - ours.length,
      deliveredShare: share,
      deliveryRecords: deliveries.length,
      misses: ours.filter((e) => e.tag1 === FEEDBACK_TAGS.miss).length,
      settledUsdc: settled,
      firstSlot: slots.length ? Math.min(...slots) : null,
      lastSlot: slots.length ? Math.max(...slots) : null,
    },
    others: { count: theirs.length, clients: new Set(theirs.map((e) => e.client)).size },
  };
}
