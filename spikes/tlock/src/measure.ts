/** The measurement both runners (Node and browser) execute, returning one JSON-able report. */
import { Buffer, roundAt, roundTime, timelockDecrypt, timelockEncrypt } from "tlock-js";

import { randomBytes } from "@noble/hashes/utils";
import { decodePayload, encodePayload, openBid, quicknet, sealBid, type BidSecret } from "./sealed-bid";
import { PublicKey } from "./web3";

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function measure(log: (s: string) => void = () => {}, opts: { leadSeconds?: number; iterations?: number } = {}) {
  const lead = opts.leadSeconds ?? 9;
  const iterations = opts.iterations ?? 30;
  const client = quicknet();
  const r: Record<string, unknown> = { library: "tlock-js 0.9.0", chain: "drand quicknet (bls-unchained-g1-rfc9380, 3 s rounds)" };

  let t = performance.now();
  const info = await client.chain().info();
  r.chainInfoMs = performance.now() - t;
  r.chainHash = info.hash;

  const bid: BidSecret = { block: new PublicKey(randomBytes(32)), bidder: new PublicKey(randomBytes(32)), price: 1_234_567n, qty: 5_000_000n, salt: randomBytes(32) };
  const commitEnd = Math.ceil(Date.now() / 1000) + lead;
  t = performance.now();
  const sealed = await sealBid(bid, commitEnd, client);
  r.sealMs = performance.now() - t;
  r.round = sealed.round;
  r.unlocksAtMinusCommitEnd = sealed.unlocksAt - commitEnd;
  r.payloadBytes = encodePayload(bid).length;
  r.armoredBytes = sealed.ciphertext.length;
  r.ciphertextSample = sealed.ciphertext.split("\n").slice(0, 2).join(" / ");
  log(`sealed for round ${sealed.round} (${lead} s ahead): ${sealed.ciphertext.length} armored bytes`);

  // Before the round: decryption must fail.
  t = performance.now();
  try {
    await openBid(sealed.ciphertext, sealed.commitment, client);
    r.earlyDecrypt = "DECRYPTED EARLY (unexpected)";
  } catch (e) {
    r.earlyDecrypt = `refused: ${(e as Error).message}`;
  }
  r.earlyDecryptMs = performance.now() - t;
  log(`before the round: ${String(r.earlyDecrypt)}`);

  // After the round: decrypts and matches the commitment.
  const waitMs = sealed.unlocksAt * 1000 - Date.now() + 1500;
  if (waitMs > 0) await sleep(waitMs);
  t = performance.now();
  const opened = await openBid(sealed.ciphertext, sealed.commitment, client);
  r.openMs = performance.now() - t;
  r.openedMatches = opened.price === bid.price && opened.qty === bid.qty && opened.block.equals(bid.block) && opened.bidder.equals(bid.bidder);
  r.secondsAfterUnlock = (Date.now() - sealed.unlocksAt * 1000) / 1000;
  log(`after the round: opened, matches commitment: ${String(r.openedMatches)}`);

  // Tampering: any changed ciphertext byte fails authentication.
  const lines = sealed.ciphertext.split("\n");
  const mid = Math.floor(lines.length / 2);
  lines[mid] = lines[mid].replace(/[A-Za-z0-9]/, (c) => (c === "A" ? "B" : "A"));
  try {
    await timelockDecrypt(lines.join("\n"), client);
    r.tampered = "DECRYPTED (unexpected)";
  } catch (e) {
    r.tampered = `refused: ${(e as Error).message}`;
  }
  // A ciphertext swapped for another bid's fails the commitment check, so a keeper cannot reveal the wrong bid.
  const other = await sealBid({ ...bid, price: bid.price + 1n }, Math.floor(Date.now() / 1000) - 10, client);
  try {
    await openBid(other.ciphertext, sealed.commitment, client);
    r.swapped = "ACCEPTED (unexpected)";
  } catch (e) {
    r.swapped = `refused: ${(e as Error).message}`;
  }

  // Timing over many operations, against a round already published (decrypt) and one 30 days ahead (encrypt).
  const past = roundAt(Date.now() - 60_000, info);
  const far = roundAt(Date.now() + 30 * 86400_000, info);
  const enc: number[] = [];
  const dec: number[] = [];
  let farCt = "";
  for (let i = 0; i < iterations; i++) {
    t = performance.now();
    farCt = await timelockEncrypt(far, Buffer.from(encodePayload(bid)), client);
    enc.push(performance.now() - t);
  }
  const pastCt = await timelockEncrypt(past, Buffer.from(encodePayload(bid)), client);
  for (let i = 0; i < Math.min(iterations, 10); i++) {
    t = performance.now();
    decodePayload(new Uint8Array(await timelockDecrypt(pastCt, client)));
    dec.push(performance.now() - t);
  }
  r.encryptMsMedian = median(enc);
  r.decryptMsMedian = median(dec);
  r.decryptMsFirst = dec[0];
  r.farRound = { round: far, unlocksAt: new Date(roundTime(info, far)).toISOString(), armoredBytes: farCt.length };
  r.iterations = { encrypt: enc.length, decrypt: dec.length };
  return r;
}
