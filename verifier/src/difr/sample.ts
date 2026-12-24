/**
 * The secret Token-DiFR sample (docs/spec.md section 6, tier `re-executed`).
 *
 * Each day has a secret derived from the verifier's master secret. A request is re-scored when
 * HMAC-SHA256(secret, requestId) read as a fraction is below the rate. Providers cannot tell which requests will be
 * re-scored, and the verifier cannot pick its targets after the fact: it publishes sha256 of the day's secret before
 * the day starts and reveals the secret afterwards, so anyone can recompute which requests were in the sample.
 */
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";

import { toHex } from "../merkle";

const enc = new TextEncoder();

export const DEFAULT_SAMPLE_RATE = 0.02;

export function epochSecret(master: Uint8Array, epoch: number): Uint8Array {
  const msg = new Uint8Array(19 + 8);
  msg.set(enc.encode("cusp.difr.sample.v1"));
  new DataView(msg.buffer).setBigUint64(19, BigInt(epoch), true);
  return hmac(sha256, master, msg);
}

/** Published before the epoch starts. */
export function secretCommitment(secret: Uint8Array): string {
  const msg = new Uint8Array(19 + secret.length);
  msg.set(enc.encode("cusp.difr.commit.v1"));
  msg.set(secret, 19);
  return toHex(sha256(msg));
}

/** The request's position in [0, 1): sampled when below the rate. */
export function samplePoint(secret: Uint8Array, requestId: string): number {
  const h = hmac(sha256, secret, enc.encode(requestId));
  return Number(new DataView(h.buffer, h.byteOffset).getBigUint64(0, false) >> 11n) / 2 ** 53;
}

export function inSample(secret: Uint8Array, requestId: string, rate = DEFAULT_SAMPLE_RATE): boolean {
  return samplePoint(secret, requestId) < rate;
}
