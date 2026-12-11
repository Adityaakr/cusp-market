/**
 * Browser-held secrets: the price, quantity and salt behind each sealed bid
 * (needed to reveal), and payment-channel session keys (sign vouchers).
 * They never leave this browser; lose them and a bid cannot be revealed.
 */
import { base58Decode, base58Encode, generateKeypair, keypairFromSecret, type KeyPair } from "@/lib/cusp/crypto";

export type BidSecret = { blockId: string; price: number; quantity: number; salt: string };

const bidKey = (commitment: string) => `cusp.secret.bid.${commitment}`;
const sessionKey = (address: string) => `cusp.secret.session.${address}`;

export function saveBidSecret(commitment: string, s: BidSecret) {
  window.localStorage.setItem(bidKey(commitment), JSON.stringify(s));
}

export function loadBidSecret(commitment: string): BidSecret | null {
  try {
    const raw = window.localStorage.getItem(bidKey(commitment));
    return raw ? (JSON.parse(raw) as BidSecret) : null;
  } catch {
    return null;
  }
}

export function createSessionKey(): KeyPair {
  const kp = generateKeypair();
  window.localStorage.setItem(sessionKey(kp.address), base58Encode(kp.secret));
  return kp;
}

export function loadSessionKey(address: string): KeyPair | null {
  const raw = window.localStorage.getItem(sessionKey(address));
  return raw ? keypairFromSecret(base58Decode(raw)) : null;
}
