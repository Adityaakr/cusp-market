/**
 * K11 spike: a sealed bid's reveal payload, time-locked with drand (tlock) until the block's commit_end, so anyone
 * (the buyer, any keeper) can reveal it once the commit phase closes and no one can read it before.
 *
 * Payload (113 bytes): version (1) || block (32) || bidder (32) || price u64 LE || qty u64 LE || salt (32). It holds
 * everything RevealBid needs, so a keeper needs no other context. After decryption, the reveal is only useful if
 * sha256("CUSP-BID" || block || bidder || price || qty || salt) equals the commitment stored on chain, which the
 * program checks anyway; `openBid` checks it too, so a keeper never submits a reveal that would fail.
 */
import { mainnetClient, roundAt, roundTime, timelockDecrypt, timelockEncrypt, Buffer, type ChainClient } from "tlock-js";

import { bidCommitment, bytesToHex } from "../../../sdk/src/crypto";
import { PublicKey } from "./web3";

export const PAYLOAD_VERSION = 1;
export const PAYLOAD_LEN = 1 + 32 + 32 + 8 + 8 + 32;

export interface BidSecret {
  block: PublicKey;
  bidder: PublicKey;
  price: bigint;
  qty: bigint;
  salt: Uint8Array;
}

export function encodePayload(b: BidSecret): Uint8Array {
  if (b.salt.length !== 32) throw new Error("salt must be 32 bytes");
  const out = new Uint8Array(PAYLOAD_LEN);
  const v = new DataView(out.buffer);
  out[0] = PAYLOAD_VERSION;
  out.set(b.block.toBytes(), 1);
  out.set(b.bidder.toBytes(), 33);
  v.setBigUint64(65, b.price, true);
  v.setBigUint64(73, b.qty, true);
  out.set(b.salt, 81);
  return out;
}

export function decodePayload(bytes: Uint8Array): BidSecret {
  if (bytes.length !== PAYLOAD_LEN || bytes[0] !== PAYLOAD_VERSION) throw new Error(`not a v${PAYLOAD_VERSION} bid payload`);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    block: new PublicKey(bytes.slice(1, 33)),
    bidder: new PublicKey(bytes.slice(33, 65)),
    price: v.getBigUint64(65, true),
    qty: v.getBigUint64(73, true),
    salt: bytes.slice(81, 113),
  };
}

export function commitmentHex(b: BidSecret): string {
  return bytesToHex(bidCommitment(b.block, b.bidder, b.price, b.qty, b.salt));
}

export interface SealedBid {
  /** The drand quicknet round whose signature unlocks the payload: the first round at or after commit_end. */
  round: number;
  /** The round's publication time, unix seconds (>= commit_end, by less than one 3 s period). */
  unlocksAt: number;
  /** age-format ciphertext, ASCII armored (what a keeper or the gateway stores). */
  ciphertext: string;
  commitment: string;
}

export function quicknet(): ChainClient {
  return mainnetClient();
}

/**
 * The first round published at or after `unlockAt` (unix seconds). tlock's own `roundAt(t)` is the round in progress at
 * t, which is published up to one period (3 s) BEFORE t: locking to it would open bids before the commit phase ends.
 */
export function firstRoundAtOrAfter(unlockAt: number, info: { genesis_time: number; period: number }): number {
  const round = roundAt(unlockAt * 1000, info as never);
  return roundTime(info as never, round) < unlockAt * 1000 ? round + 1 : round;
}

/**
 * Seal a bid so it opens at `commitEnd + marginSecs`. The margin covers the gap between the Solana clock (which
 * `commit_end` is checked against) and drand's wall clock; the reveal window must be longer than it.
 */
export async function sealBid(b: BidSecret, commitEnd: number, client: ChainClient = quicknet(), marginSecs = 0): Promise<SealedBid> {
  const info = await client.chain().info();
  const round = firstRoundAtOrAfter(commitEnd + marginSecs, info);
  const ciphertext = await timelockEncrypt(round, Buffer.from(encodePayload(b)), client);
  return { round, unlocksAt: roundTime(info, round) / 1000, ciphertext, commitment: commitmentHex(b) };
}

/** Decrypts once the round is out (throws before) and checks the commitment the chain holds. */
export async function openBid(ciphertext: string, onChainCommitment: string, client: ChainClient = quicknet()): Promise<BidSecret> {
  const plain = await timelockDecrypt(ciphertext, client);
  const b = decodePayload(new Uint8Array(plain));
  if (commitmentHex(b) !== onChainCommitment) throw new Error("decrypted bid does not match the on-chain commitment");
  return b;
}
