/**
 * Wire helpers for the 402 front door (x402 and MPP), ported from `gateway/src/spot/wire.ts` to run in a Worker:
 * base64url, JCS (RFC 8785) for the integer-only JSON these protocols carry, the HMAC-SHA256 challenge binding, and a
 * static decoder for the client-built transaction that opens (or tops up) a Foundation payment channel. The decoder
 * reads the compiled message, never the HTTP envelope; callers compare every field with what CUSP's own challenge
 * asked for before CUSP adds its fee-payer signature.
 */
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";

import { encodeBase58 as encode58 } from "@cusp/sdk/base58";

import { channelAddress, eventAuthority, PAYMENT_CHANNELS_PROGRAM, PC_IX, splitsHash, type SplitEntry } from "./channels";
import { associatedTokenAddress, ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, decodeTransaction, isWritableIndex, MAX_TX_BYTES, SYSTEM_PROGRAM, SYSVAR_RENT, TOKEN_PROGRAM, verifySignatureAt, type DecodedTransaction } from "./solana";

const te = new TextEncoder();
const td = new TextDecoder();

export function b64url(b: Uint8Array | string): string {
  const bytes = typeof b === "string" ? te.encode(b) : b;
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const pad = s.length % 4 === 2 ? "==" : s.length % 4 === 3 ? "=" : "";
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad), (c) => c.charCodeAt(0));
}

export function b64(b: Uint8Array | string): string {
  const bytes = typeof b === "string" ? te.encode(b) : b;
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin);
}

export function fromB64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

export const utf8 = (b: Uint8Array) => td.decode(b);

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
  return b64url(hmac(sha256, secret, te.encode(input)));
}

/** Constant-time string comparison. */
export function sameString(a: string, b: string): boolean {
  const x = te.encode(a);
  const y = te.encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i]! ^ y[i]!;
  return d === 0;
}

export const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export const sameSplits = (a: SplitEntry[], b: SplitEntry[]) => {
  const x = splitsHash(a);
  const y = splitsHash(b);
  return x.every((v, i) => v === y[i]);
};

// ---------------------------------------------------------------- open transaction

const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

export interface DecodedOpen {
  tx: DecodedTransaction;
  version: "legacy" | number;
  feePayer: string;
  recentBlockhash: string;
  payer: string;
  rentPayer: string;
  payee: string;
  mint: string;
  authorizedSigner: string;
  channel: string;
  tokenProgram: string;
  salt: bigint;
  deposit: bigint;
  gracePeriod: number;
  openSlot: bigint;
  splits: SplitEntry[];
  memos: string[];
}

export class OpenTxError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

type Ix = { program: string; accounts: number[]; data: Uint8Array };

/**
 * The rules every client-built channel transaction shares (x402 SVM acceptance policy): it decodes, fits, uses no
 * address lookup tables, has CUSP as fee payer, and is a compute-budget prefix within the caps, exactly one
 * payment-channels instruction, then at most four Memo or Lighthouse instructions.
 */
function readChannelTx(base64: string, expect: { feePayer: string; programId?: string }, disc: number, name: string): { tx: DecodedTransaction; keys: string[]; ixs: Ix[]; index: number; memos: string[] } {
  const programId = expect.programId ?? PAYMENT_CHANNELS_PROGRAM;
  let wire: Uint8Array;
  let tx: DecodedTransaction;
  try {
    wire = fromB64(base64);
    tx = decodeTransaction(wire);
  } catch (e) {
    throw new OpenTxError("malformed_transaction", `transaction does not decode: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (wire.length > MAX_TX_BYTES) throw new OpenTxError("transaction_too_large", `transaction exceeds ${MAX_TX_BYTES} bytes`);
  if (tx.lookupTables) throw new OpenTxError("address_lookup_tables", "address lookup tables are not accepted");
  const keys = tx.keys;
  const feePayer = keys[0];
  if (feePayer !== expect.feePayer) throw new OpenTxError("wrong_fee_payer", `fee payer ${feePayer} is not ${expect.feePayer}`);

  const ixs = tx.instructions.map((ix) => ({ program: keys[ix.programIndex]!, accounts: ix.accounts, data: ix.data }));
  let i = 0;
  let sawLimit = false;
  let sawPrice = false;
  while (i < ixs.length && ixs[i]!.program === COMPUTE_BUDGET_PROGRAM) {
    const d = ixs[i]!.data;
    if (d[0] === 2 && d.length === 5 && !sawLimit) {
      if (dv(d).getUint32(1, true) > 400_000) throw new OpenTxError("compute_budget", "compute-unit limit above 400000");
      sawLimit = true;
    } else if (d[0] === 3 && d.length === 9 && !sawPrice) {
      if (dv(d).getBigUint64(1, true) > 5_000_000n) throw new OpenTxError("compute_budget", "compute-unit price above 5000000 microlamports");
      sawPrice = true;
    } else throw new OpenTxError("compute_budget", "only one SetComputeUnitLimit and one SetComputeUnitPrice are accepted");
    i++;
  }
  const main = ixs[i];
  if (!main || main.program !== programId || main.data[0] !== disc) throw new OpenTxError(`missing_${name}`, `expected exactly one payment-channels ${name} after the compute-budget prefix`);
  const index = i++;
  const suffix = ixs.slice(i);
  if (suffix.length > 4) throw new OpenTxError("unexpected_instruction", `more than four instructions after ${name}`);
  const memos: string[] = [];
  let lighthouse = 0;
  for (const s of suffix) {
    if (s.program === MEMO_PROGRAM) memos.push(utf8(s.data));
    else if (s.program === LIGHTHOUSE_PROGRAM) lighthouse++;
    else throw new OpenTxError("unexpected_instruction", `instruction to ${s.program} is not allowed`);
  }
  if (lighthouse > 3) throw new OpenTxError("unexpected_instruction", "more than three Lighthouse instructions");
  return { tx, keys, ixs, index, memos };
}

/**
 * Decode and statically check a client-built `open` transaction before CUSP signs it as fee payer. Enforces the
 * x402 SVM acceptance policy (which the MPP session draft's open checks are a subset of): only a compute-budget
 * prefix, exactly one canonical `open` with its 14 accounts in order and no trailing data, an optional Memo or
 * Lighthouse suffix, no address lookup tables, the expected fee payer, exactly {payer, fee payer} as signers, a valid
 * payer signature, and the fee payer never used outside its `open` seats.
 */
export function decodeOpenTx(base64: string, expect: { feePayer: string; programId?: string }): DecodedOpen {
  const programId = expect.programId ?? PAYMENT_CHANNELS_PROGRAM;
  const { tx, keys, ixs, index: openIndex, memos } = readChannelTx(base64, expect, PC_IX.open, "open");
  const feePayer = keys[0]!;
  const open = ixs[openIndex]!;

  // open data: disc u8, salt u64, deposit u64, grace u32, open_slot u64, count u32, count × (pubkey, u16)
  const d = open.data;
  const head = 1 + 8 + 8 + 4 + 8;
  if (d.length < head + 4) throw new OpenTxError("malformed_open", "open data truncated");
  const v = dv(d);
  const count = v.getUint32(head, true);
  if (d.length !== head + 4 + count * 34) throw new OpenTxError("malformed_open", "open data has trailing or missing bytes");
  const splits: SplitEntry[] = [];
  for (let k = 0; k < count; k++) {
    const o = head + 4 + k * 34;
    splits.push({ recipient: encode58(d.slice(o, o + 32)), bps: v.getUint16(o + 32, true) });
  }
  if (open.accounts.length !== 14) throw new OpenTxError("malformed_open", `open has ${open.accounts.length} accounts, expected 14`);
  const a = open.accounts.map((k) => keys[k]!);
  const [payer, rentPayer, payee, mint, authorizedSigner, channel, payerAta, channelAta, tokenProgram, system, rent, ataProgram, evAuthority, self] = a as [string, string, string, string, string, string, string, string, string, string, string, string, string, string];
  const salt = v.getBigUint64(1, true);
  const deposit = v.getBigUint64(9, true);
  const gracePeriod = v.getUint32(17, true);
  const openSlot = v.getBigUint64(21, true);
  if (tokenProgram !== TOKEN_PROGRAM) throw new OpenTxError("token_program", "only the SPL Token program is accepted");
  const fixed: [string, string, string][] = [
    [system, SYSTEM_PROGRAM, "system_program"],
    [rent, SYSVAR_RENT, "rent"],
    [ataProgram, ATA_PROGRAM, "associated_token_program"],
    [evAuthority, eventAuthority(programId), "event_authority"],
    [self, programId, "self_program"],
    [payerAta, associatedTokenAddress(mint, payer, tokenProgram), "payer_token_account"],
    [channelAta, associatedTokenAddress(mint, channel, tokenProgram), "channel_token_account"],
    [channel, channelAddress({ payer, payee, mint, authorizedSigner, salt, openSlot }, programId)[0], "channel"],
  ];
  for (const [got, want, name] of fixed) if (got !== want) throw new OpenTxError("malformed_open", `${name} is ${got}, expected ${want}`);
  if (rentPayer !== feePayer) throw new OpenTxError("wrong_rent_payer", "rent payer must be the fee payer");
  for (const [n, ix] of ixs.entries()) {
    if (n === openIndex) continue;
    if (ix.accounts.some((k) => keys[k] === feePayer) || ix.program === feePayer) throw new OpenTxError("fee_payer_misuse", "the fee payer appears outside the open instruction");
  }
  if (!a.every((k, pos) => k !== feePayer || pos === 1 || pos === 2 || pos === 4)) throw new OpenTxError("fee_payer_misuse", "the fee payer appears in an open seat other than rent payer, payee or authorized signer");
  const writableOk = new Set([payer, rentPayer, channel, payerAta, channelAta]);
  keys.forEach((k, idx) => {
    if (isWritableIndex(tx, idx) && !writableOk.has(k)) throw new OpenTxError("unexpected_writable", `${k} is writable`);
  });
  const signers = keys.slice(0, tx.numRequiredSignatures);
  const want = new Set([payer, feePayer]);
  if (signers.length !== want.size || !signers.every((k) => want.has(k))) throw new OpenTxError("unexpected_signers", `required signers are ${signers.join(",")}`);
  if (!verifySignatureAt(tx, signers.indexOf(payer))) throw new OpenTxError("bad_payer_signature", "the payer's signature is missing or invalid");

  return { tx, version: tx.version, feePayer, recentBlockhash: tx.recentBlockhash, payer, rentPayer, payee, mint, authorizedSigner, channel, tokenProgram, salt, deposit, gracePeriod, openSlot, splits, memos };
}

export interface DecodedTopUp {
  tx: DecodedTransaction;
  payer: string;
  channel: string;
  mint: string;
  amount: bigint;
  memos: string[];
}

/**
 * Decode and statically check a client-built `top_up` before CUSP signs it as fee payer: the same envelope as an
 * `open`, the canonical six accounts, and CUSP's key in no instruction at all.
 */
export function decodeTopUpTx(base64: string, expect: { feePayer: string; programId?: string }): DecodedTopUp {
  const { tx, keys, ixs, index, memos } = readChannelTx(base64, expect, PC_IX.topUp, "top_up");
  const feePayer = keys[0]!;
  const ix = ixs[index]!;
  if (ix.data.length !== 9) throw new OpenTxError("malformed_top_up", "top_up data has trailing or missing bytes");
  if (ix.accounts.length !== 6) throw new OpenTxError("malformed_top_up", `top_up has ${ix.accounts.length} accounts, expected 6`);
  const [payer, channel, payerAta, channelAta, mint, tokenProgram] = ix.accounts.map((k) => keys[k]!) as [string, string, string, string, string, string];
  if (tokenProgram !== TOKEN_PROGRAM) throw new OpenTxError("token_program", "only the SPL Token program is accepted");
  if (payerAta !== associatedTokenAddress(mint, payer, tokenProgram)) throw new OpenTxError("malformed_top_up", "payer_token_account is not the payer's");
  if (channelAta !== associatedTokenAddress(mint, channel, tokenProgram)) throw new OpenTxError("malformed_top_up", "channel_token_account is not the channel's");
  for (const x of ixs) if (x.program === feePayer || x.accounts.some((k) => keys[k] === feePayer)) throw new OpenTxError("fee_payer_misuse", "the fee payer appears in an instruction");
  const writableOk = new Set([payer, feePayer, channel, payerAta, channelAta]);
  keys.forEach((k, idx) => {
    if (isWritableIndex(tx, idx) && !writableOk.has(k)) throw new OpenTxError("unexpected_writable", `${k} is writable`);
  });
  const signers = keys.slice(0, tx.numRequiredSignatures);
  if (signers.length !== 2 || !signers.includes(payer)) throw new OpenTxError("unexpected_signers", `required signers are ${signers.join(",")}`);
  if (!verifySignatureAt(tx, signers.indexOf(payer))) throw new OpenTxError("bad_payer_signature", "the payer's signature is missing or invalid");
  return { tx, payer, channel, mint, amount: dv(ix.data).getBigUint64(1, true), memos };
}
