/**
 * Feedback on the Solana Agent Registry (8004), read back from the registry's own events: decoding them from
 * transaction logs, and counting CUSP's attestations apart from everyone else's. No web3.js, so the gateway Worker and
 * the site read them too. `agent-registry.ts` re-exports everything here.
 */
import { bytesToHex } from "@noble/hashes/utils";

import { encodeBase58 } from "./base58";

/** Tags CUSP writes. tag1 follows the 8004 standard tags where one fits, so other 8004 readers score it too. */
export const FEEDBACK_TAGS = {
  delivery: "successRate",
  settlement: "revenues",
  miss: "cusp.miss",
  referral: "cusp.referral",
} as const;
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
  pubkey = () => encodeBase58(this.take(32));
  bytes32 = () => bytesToHex(this.take(32));
  u8 = () => this.take(1)[0]!;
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
      stack.push(inv[1]!);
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
