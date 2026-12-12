/**
 * Wire helpers shared by the x402 `upto` and MPP `session` front doors: base64url, JCS (RFC 8785) for the integer-only
 * JSON these protocols use, and a static decoder for the client-built transaction that opens a Foundation payment
 * channel. The decoder never trusts the HTTP envelope: it reads the compiled message, and the callers compare every
 * field against what CUSP's own challenge asked for before CUSP adds its fee-payer signature.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { PublicKey, verify } from "@cusp/sdk";
import {
  getAssociatedTokenAddressSync,
  PAYMENT_CHANNELS_PROGRAM_ID,
  pcChannelPda,
  pcEventAuthority,
  splitsHash,
  TOKEN_PROGRAM_ID,
  type SplitEntry,
  VersionedTransaction,
} from "@cusp/sdk/payment-channels";



export const b64url = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");
export const fromB64url = (s: string) => Buffer.from(s, "base64url");

/** RFC 8785 for the JSON these protocols carry (strings, integers, booleans, arrays, objects). */
export function jcs(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("JCS: non-finite number");
    return JSON.stringify(v);
  }
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return `[${v.map(jcs).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(o[k])}`).join(",")}}`;
  }
  throw new Error(`JCS: unsupported ${typeof v}`);
}

/** The HMAC-SHA256 challenge id of draft-httpauth-payment-01 §"Recommended: HMAC-SHA256 Binding". */
export function challengeId(secret: Uint8Array, p: { realm: string; method: string; intent: string; request: string; expires?: string; digest?: string; opaque?: string }): string {
  const input = [p.realm, p.method, p.intent, p.request, p.expires ?? "", p.digest ?? "", p.opaque ?? ""].join("|");
  return b64url(createHmac("sha256", secret).update(input).digest());
}

export function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

// ---------------------------------------------------------------- open transaction

const COMPUTE_BUDGET = new PublicKey("ComputeBudget111111111111111111111111111111");
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const LIGHTHOUSE = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
const SYSTEM = new PublicKey("11111111111111111111111111111111");
const RENT = new PublicKey("SysvarRent111111111111111111111111111111111");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export interface DecodedOpen {
  tx: VersionedTransaction;
  version: "legacy" | 0;
  feePayer: PublicKey;
  recentBlockhash: string;
  payer: PublicKey;
  rentPayer: PublicKey;
  payee: PublicKey;
  mint: PublicKey;
  authorizedSigner: PublicKey;
  channel: PublicKey;
  tokenProgram: PublicKey;
  salt: bigint;
  deposit: bigint;
  gracePeriod: number;
  openSlot: bigint;
  splits: SplitEntry[];
  memos: string[];
}

export class OpenTxError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Decode and statically check a client-built `open` transaction before CUSP signs it as fee payer. Enforces the
 * x402 `upto` SVM acceptance policy (which the MPP session draft's open checks are a subset of): only a compute-budget
 * prefix, exactly one canonical `open` with the 14 accounts in order and no trailing data, an optional Memo/Lighthouse
 * suffix, no address lookup tables, the expected fee payer, exactly {payer, fee payer} as signers, a valid payer
 * signature, and the fee payer never used outside its `open` seats.
 */
export function decodeOpenTx(base64: string, expect: { feePayer: PublicKey; programId?: PublicKey }): DecodedOpen {
  const programId = expect.programId ?? PAYMENT_CHANNELS_PROGRAM_ID;
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  } catch (e) {
    throw new OpenTxError("malformed_transaction", `transaction does not decode: ${(e as Error).message}`);
  }
  const m = tx.message;
  const version = m.version;
  if (version !== "legacy" && version !== 0) throw new OpenTxError("unsupported_transaction_version", `message version ${String(version)} is not accepted`);
  if (Buffer.from(base64, "base64").length > 1232) throw new OpenTxError("transaction_too_large", "transaction exceeds 1232 bytes");
  if (m.addressTableLookups.length) throw new OpenTxError("address_lookup_tables", "address lookup tables are not accepted");
  const keys = m.staticAccountKeys;
  const feePayer = keys[0];
  if (!feePayer?.equals(expect.feePayer)) throw new OpenTxError("wrong_fee_payer", `fee payer ${feePayer?.toBase58()} is not ${expect.feePayer.toBase58()}`);

  const ixs = m.compiledInstructions.map((ix) => ({ program: keys[ix.programIdIndex], accounts: ix.accountKeyIndexes, data: Uint8Array.from(ix.data) }));
  let i = 0;
  let sawLimit = false;
  let sawPrice = false;
  while (i < ixs.length && ixs[i].program.equals(COMPUTE_BUDGET)) {
    const d = ixs[i].data;
    const v = Buffer.from(d);
    if (d[0] === 2 && d.length === 5 && !sawLimit) {
      if (v.readUInt32LE(1) > 400_000) throw new OpenTxError("compute_budget", "compute-unit limit above 400000");
      sawLimit = true;
    } else if (d[0] === 3 && d.length === 9 && !sawPrice) {
      if (v.readBigUInt64LE(1) > 5_000_000n) throw new OpenTxError("compute_budget", "compute-unit price above 5000000 microlamports");
      sawPrice = true;
    } else throw new OpenTxError("compute_budget", "only one SetComputeUnitLimit and one SetComputeUnitPrice are accepted");
    i++;
  }
  const open = ixs[i];
  if (!open || !open.program.equals(programId) || open.data[0] !== 1) throw new OpenTxError("missing_open", "expected exactly one payment-channels open after the compute-budget prefix");
  const openIndex = i++;
  const suffix = ixs.slice(i);
  if (suffix.length > 4) throw new OpenTxError("unexpected_instruction", "more than four instructions after open");
  const memos: string[] = [];
  let lighthouse = 0;
  for (const s of suffix) {
    if (s.program.equals(MEMO)) memos.push(Buffer.from(s.data).toString("utf8"));
    else if (s.program.equals(LIGHTHOUSE)) lighthouse++;
    else throw new OpenTxError("unexpected_instruction", `instruction to ${s.program.toBase58()} is not allowed`);
    if (s.accounts.some((k) => keys[k].equals(feePayer))) throw new OpenTxError("fee_payer_misuse", "the fee payer appears in a suffix instruction");
  }
  if (lighthouse > 3) throw new OpenTxError("unexpected_instruction", "more than three Lighthouse instructions");

  // open data: salt u64, deposit u64, grace u32, open_slot u64, count u32, count × (pubkey, u16)
  const d = Buffer.from(open.data);
  const head = 1 + 8 + 8 + 4 + 8;
  if (d.length < head + 4) throw new OpenTxError("malformed_open", "open data truncated");
  const count = d.readUInt32LE(head);
  if (d.length !== head + 4 + count * 34) throw new OpenTxError("malformed_open", "open data has trailing or missing bytes");
  const splits: SplitEntry[] = [];
  for (let k = 0; k < count; k++) {
    const o = head + 4 + k * 34;
    splits.push({ recipient: new PublicKey(d.subarray(o, o + 32)), bps: d.readUInt16LE(o + 32) });
  }
  if (open.accounts.length !== 14) throw new OpenTxError("malformed_open", `open has ${open.accounts.length} accounts, expected 14`);
  const a = open.accounts.map((k) => keys[k]);
  const [payer, rentPayer, payee, mint, authorizedSigner, channel, payerAta, channelAta, tokenProgram, system, rent, ataProgram, eventAuthority, self] = a;
  const salt = d.readBigUInt64LE(1);
  const deposit = d.readBigUInt64LE(9);
  const gracePeriod = d.readUInt32LE(17);
  const openSlot = d.readBigUInt64LE(21);
  if (!tokenProgram.equals(TOKEN_PROGRAM_ID)) throw new OpenTxError("token_program", "only the SPL Token program is accepted");
  const fixed: [PublicKey, PublicKey, string][] = [
    [system, SYSTEM, "system_program"],
    [rent, RENT, "rent"],
    [ataProgram, ATA_PROGRAM, "associated_token_program"],
    [eventAuthority, pcEventAuthority(programId), "event_authority"],
    [self, programId, "self_program"],
    [payerAta, getAssociatedTokenAddressSync(mint, payer, true, tokenProgram), "payer_token_account"],
    [channelAta, getAssociatedTokenAddressSync(mint, channel, true, tokenProgram), "channel_token_account"],
    [channel, pcChannelPda({ payer, payee, mint, authorizedSigner, salt, openSlot }, programId)[0], "channel"],
  ];
  for (const [got, want, name] of fixed) if (!got.equals(want)) throw new OpenTxError("malformed_open", `${name} is ${got.toBase58()}, expected ${want.toBase58()}`);
  if (!rentPayer.equals(feePayer)) throw new OpenTxError("wrong_rent_payer", "rent payer must be the fee payer");
  // The fee payer may sit only in its own seats (rent payer, and payee/authorized signer when those roles coincide).
  for (const [n, ix] of ixs.entries()) {
    if (n === openIndex) continue;
    if (ix.accounts.some((k) => keys[k].equals(feePayer)) || ix.program.equals(feePayer)) throw new OpenTxError("fee_payer_misuse", "the fee payer appears outside the open instruction");
  }
  const openSeatsOk = a.every((k, pos) => !k.equals(feePayer) || pos === 1 || pos === 2 || pos === 4);
  if (!openSeatsOk) throw new OpenTxError("fee_payer_misuse", "the fee payer appears in an open seat other than rent payer, payee or authorized signer");
  // Writable accounts: payer, rent payer, channel, the two token accounts (and the fee payer, which is the rent payer).
  const writableOk = new Set([payer, rentPayer, channel, payerAta, channelAta].map((k) => k.toBase58()));
  keys.forEach((k, idx) => {
    if (m.isAccountWritable(idx) && !writableOk.has(k.toBase58())) throw new OpenTxError("unexpected_writable", `${k.toBase58()} is writable`);
  });
  // Signers: exactly {payer, fee payer}, and the payer's signature already valid.
  const nSigners = m.header.numRequiredSignatures;
  const signers = keys.slice(0, nSigners);
  const want = new Set([payer.toBase58(), feePayer.toBase58()]);
  if (signers.length !== want.size || !signers.every((k) => want.has(k.toBase58()))) throw new OpenTxError("unexpected_signers", `required signers are ${signers.map((k) => k.toBase58()).join(",")}`);
  const payerIdx = signers.findIndex((k) => k.equals(payer));
  const payerSig = tx.signatures[payerIdx];
  if (!payerSig || payerSig.every((b) => b === 0) || !verify(payer, m.serialize(), payerSig)) throw new OpenTxError("bad_payer_signature", "the payer's signature is missing or invalid");

  return { tx, version, feePayer, recentBlockhash: m.recentBlockhash, payer, rentPayer, payee, mint, authorizedSigner, channel, tokenProgram, salt, deposit, gracePeriod, openSlot, splits, memos };
}

export const sameSplits = (a: SplitEntry[], b: SplitEntry[]) => Buffer.from(splitsHash(a)).equals(Buffer.from(splitsHash(b)));
