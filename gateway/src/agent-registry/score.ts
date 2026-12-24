/**
 * CUSP scores mirrored to the Solana Agent Registry (docs/spec.md section 9). The verifier's daily score tree is the
 * source; each leaf becomes one feedback from CUSP's attestor key on the provider's 8004 agent:
 *
 * - tag1 `cusp.score.v1`, tag2 `e<epoch>` (UTC day number);
 * - value = score_bps with two decimals (0.00-100.00), and score = the same rounded, so ATOM folds it in;
 * - feedbackFileHash = the leaf's tree hash, sha256(0x00 ‖ leaf bytes), so a reader holding the leaf and its proof
 *   checks it against the root anchored for that epoch, without trusting the attestor's word for the number;
 * - feedbackUri names the leaf (`cusp:score:<epoch>:<hash>`), or the gateway's copy when a base URL is given.
 *
 * The CUSP program is the record (post_score); the mirror is for 8004 readers.
 */
import { createHash } from "node:crypto";

import { REGISTRY_LIMITS, type FeedbackPlan, type NewFeedbackEvent, type RegistryEvent } from "@cusp/sdk/agent-registry";

export const SCORE_TAG = "cusp.score.v1";

export interface ScoreLeafView {
  provider: string;
  manifestRoot: string;
  epoch: number;
  scoreBps: number;
}

export interface MirroredLeaf {
  leaf: ScoreLeafView;
  /** Hex of the encoded leaf (verifier/src/leaves.ts encodeScoreLeaf). */
  bytes: string;
  /** Hex sha256(0x00 ‖ bytes). */
  hash: string;
  proof: string[];
}

const sha = (...parts: Uint8Array[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const cmp = (a: Uint8Array, b: Uint8Array) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
};

/** Checks a leaf against a score root: leaf hash, then sorted-pair hashing up the proof. */
export function leafProves(m: MirroredLeaf, root: string): boolean {
  let h = sha(Uint8Array.of(0), bytes(m.bytes));
  if (hex(h) !== m.hash) return false;
  for (const p of m.proof) {
    const s = bytes(p);
    h = cmp(h, s) <= 0 ? sha(Uint8Array.of(1), h, s) : sha(Uint8Array.of(1), s, h);
  }
  return hex(h) === root;
}

export function scoreFeedback(m: MirroredLeaf, endpoint: string, gatewayBase?: string): FeedbackPlan {
  const { epoch, scoreBps } = m.leaf;
  if (!Number.isInteger(scoreBps) || scoreBps < 0 || scoreBps > 10_000) throw new Error("score_bps must be 0..10000");
  if (!/^[0-9a-f]{64}$/.test(m.hash)) throw new Error("leaf hash must be 32 bytes of hex");
  const feedbackUri = gatewayBase ? `${gatewayBase.replace(/\/$/, "")}/v1/scores/${epoch}/${m.hash}.json` : `cusp:score:${epoch}:${m.hash}`;
  if (Buffer.byteLength(feedbackUri) > REGISTRY_LIMITS.uri) throw new Error("feedback URI is over the registry's 250 bytes");
  if (Buffer.byteLength(endpoint) > REGISTRY_LIMITS.endpoint) throw new Error("endpoint is over the registry's 250 bytes");
  return { value: BigInt(scoreBps), valueDecimals: 2, score: Math.round(scoreBps / 100), tag1: SCORE_TAG, tag2: `e${epoch}`, endpoint, feedbackUri, feedbackFileHash: bytes(m.hash) };
}

export interface MirroredScore {
  epoch: number;
  scoreBps: number;
  leafHash: string;
  client: string;
  slot: number;
}

/** The scores CUSP's attestors mirrored onto one agent, newest epoch first; revoked feedback is dropped. */
export function mirroredScores(events: readonly RegistryEvent[], asset: string, attestors: readonly string[]): MirroredScore[] {
  const mine = new Set(attestors);
  const revoked = new Set(events.filter((e) => e.kind === "revoked" && e.asset === asset).map((e) => `${e.client}:${e.feedbackIndex}`));
  return events
    .filter((e): e is NewFeedbackEvent => e.kind === "feedback" && e.asset === asset && mine.has(e.client) && e.tag1 === SCORE_TAG && !revoked.has(`${e.client}:${e.feedbackIndex}`))
    .map((e) => ({ epoch: Number(e.tag2.slice(1)), scoreBps: Number(e.value), leafHash: e.feedbackFileHash ?? "", client: e.client, slot: Number(e.slot) }))
    .sort((a, b) => b.epoch - a.epoch || b.slot - a.slot);
}
