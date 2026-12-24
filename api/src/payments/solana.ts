/**
 * The smallest Solana client the settler needs, with no web3.js, so it runs in a Worker cron: legacy transactions
 * (compile, sign, serialize), program-derived and associated token addresses, and a JSON-RPC client over `fetch`.
 * Every byte layout is checked against @solana/web3.js in `test/payments/solana.test.ts`.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";

import { decodeBase58, encodeBase58 } from "@cusp/sdk/base58";

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSVAR_INSTRUCTIONS = "Sysvar1nstructions1111111111111111111111111";
export const SYSVAR_RENT = "SysvarRent111111111111111111111111111111111";
export const ED25519_PROGRAM = "Ed25519SigVerify111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const MAX_TX_BYTES = 1232;

export interface AccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

export interface Instruction {
  programId: string;
  keys: AccountMeta[];
  data: Uint8Array;
}

/** Anything that can sign a transaction message: an in-memory key here, a KMS before mainnet. */
export interface TxSigner {
  publicKey: string;
  sign(message: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

export function keySigner(seed: Uint8Array): TxSigner {
  const s = seed.slice(0, 32);
  return { publicKey: encodeBase58(ed25519.getPublicKey(s)), sign: (m) => ed25519.sign(m, s) };
}

// ---------------------------------------------------------------- bytes

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export const u8 = (n: number) => Uint8Array.of(n);
export function u16le(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}
export function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
export function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}
export function i64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
}

export function compactU16(n: number): Uint8Array {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const elem = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(elem);
      break;
    }
    out.push(elem | 0x80);
  }
  return Uint8Array.from(out);
}

export function pubkeyBytes(k: string): Uint8Array {
  const b = decodeBase58(k);
  if (b.length !== 32) throw new RangeError(`not a 32-byte public key: ${k}`);
  return b;
}

export function toBase64(b: Uint8Array): string {
  let bin = "";
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin);
}

export function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

// ---------------------------------------------------------------- addresses

export function isOnCurve(b: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(b);
    return true;
  } catch {
    return false;
  }
}

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

export function createProgramAddress(seeds: Uint8Array[], programId: string): string | null {
  for (const s of seeds) if (s.length > 32) throw new RangeError("a seed is longer than 32 bytes");
  const h = sha256(concat(...seeds, pubkeyBytes(programId), PDA_MARKER));
  return isOnCurve(h) ? null : encodeBase58(h);
}

export function findProgramAddress(seeds: Uint8Array[], programId: string): [string, number] {
  for (let bump = 255; bump >= 0; bump--) {
    const a = createProgramAddress([...seeds, u8(bump)], programId);
    if (a) return [a, bump];
  }
  throw new Error("no viable bump seed");
}

export function associatedTokenAddress(mint: string, owner: string, tokenProgram = TOKEN_PROGRAM): string {
  return findProgramAddress([pubkeyBytes(owner), pubkeyBytes(tokenProgram), pubkeyBytes(mint)], ATA_PROGRAM)[0];
}

/** Create the owner's associated token account if it does not exist (`CreateIdempotent`). */
export function createAtaIdempotentIx(payer: string, owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): Instruction {
  return {
    programId: ATA_PROGRAM,
    data: u8(1),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associatedTokenAddress(mint, owner, tokenProgram), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
  };
}

export function computeUnitLimitIx(units: number): Instruction {
  return { programId: COMPUTE_BUDGET_PROGRAM, keys: [], data: concat(u8(2), u32le(units)) };
}

// ---------------------------------------------------------------- transactions

export interface CompiledMessage {
  bytes: Uint8Array;
  signers: string[];
}

/** Compile a legacy message: fee payer first, then writable signers, readonly signers, writable, readonly. */
export function compileLegacyMessage(feePayer: string, instructions: Instruction[], recentBlockhash: string): CompiledMessage {
  const metas = new Map<string, { s: boolean; w: boolean }>();
  const touch = (k: string, s: boolean, w: boolean) => {
    const m = metas.get(k);
    if (m) {
      m.s ||= s;
      m.w ||= w;
    } else metas.set(k, { s, w });
  };
  touch(feePayer, true, true);
  for (const ix of instructions) {
    for (const k of ix.keys) touch(k.pubkey, k.isSigner, k.isWritable);
    touch(ix.programId, false, false);
  }
  const rest = [...metas.entries()].filter(([k]) => k !== feePayer);
  const group = (s: boolean, w: boolean) => rest.filter(([, m]) => m.s === s && m.w === w).map(([k]) => k);
  const ordered = [feePayer, ...group(true, true), ...group(true, false), ...group(false, true), ...group(false, false)];
  const numSigners = 1 + group(true, true).length + group(true, false).length;
  const index = new Map(ordered.map((k, i) => [k, i]));
  const header = Uint8Array.of(numSigners, group(true, false).length, group(false, false).length);
  const ixBytes = instructions.map((ix) =>
    concat(u8(index.get(ix.programId)!), compactU16(ix.keys.length), Uint8Array.from(ix.keys.map((k) => index.get(k.pubkey)!)), compactU16(ix.data.length), ix.data),
  );
  const bytes = concat(header, compactU16(ordered.length), ...ordered.map(pubkeyBytes), pubkeyBytes(recentBlockhash), compactU16(instructions.length), ...ixBytes);
  return { bytes, signers: ordered.slice(0, numSigners) };
}

/** Compile, sign with every signer the message needs, and serialize. Throws if a signer is missing. */
export async function buildTransaction(feePayer: TxSigner, instructions: Instruction[], recentBlockhash: string, cosigners: TxSigner[] = []): Promise<{ wire: Uint8Array; signature: string }> {
  const msg = compileLegacyMessage(feePayer.publicKey, instructions, recentBlockhash);
  const by = new Map([feePayer, ...cosigners].map((s) => [s.publicKey, s]));
  const sigs: Uint8Array[] = [];
  for (const k of msg.signers) {
    const s = by.get(k);
    if (!s) throw new Error(`transaction needs a signature from ${k}`);
    sigs.push(await s.sign(msg.bytes));
  }
  const wire = concat(compactU16(sigs.length), ...sigs, msg.bytes);
  return { wire, signature: encodeBase58(sigs[0]!) };
}

/** Serialized size of a transaction with these instructions, for packing. */
export function transactionSize(feePayer: string, instructions: Instruction[]): number {
  const msg = compileLegacyMessage(feePayer, instructions, SYSTEM_PROGRAM);
  return compactU16(msg.signers.length).length + 64 * msg.signers.length + msg.bytes.length;
}

// ---------------------------------------------------------------- RPC

export interface AccountInfo {
  owner: string;
  lamports: number;
  data: Uint8Array;
  executable: boolean;
}

export type Commitment = "processed" | "confirmed" | "finalized";

/** Whether `s` is a base58 32-byte address. */
export function isAddress(s: string): boolean {
  try {
    return decodeBase58(s).length === 32;
  } catch {
    return false;
  }
}

export class RpcError extends Error {
  readonly code: number | null;
  readonly logs: string[];
  constructor(message: string, code: number | null = null, logs: string[] = []) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.logs = logs;
  }
}

export interface SolanaRpc {
  getAccountInfo(address: string): Promise<AccountInfo | null>;
  getMultipleAccounts(addresses: string[]): Promise<(AccountInfo | null)[]>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  getSlot(): Promise<number>;
  sendTransaction(wire: Uint8Array): Promise<string>;
  confirm(signature: string, timeoutMs?: number): Promise<void>;
}

export class JsonRpc implements SolanaRpc {
  private id = 0;
  readonly url: string;
  readonly commitment: Commitment;
  private readonly fetcher: typeof fetch;
  private readonly retries: number;

  constructor(url: string, opts: { commitment?: Commitment; fetch?: typeof fetch; retries?: number } = {}) {
    this.url = url;
    this.commitment = opts.commitment ?? "confirmed";
    this.fetcher = opts.fetch ?? ((input, init) => fetch(input, init));
    this.retries = opts.retries ?? 5;
  }

  async call<T>(method: string, params: unknown[]): Promise<T> {
    // Rate limits and gateway errors are retried with backoff (every call here is safe to repeat: re-sending a signed
    // transaction lands it at most once).
    let res: Response | null = null;
    for (let attempt = 0; ; attempt++) {
      res = await this.fetcher(this.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }) });
      if (res.ok || attempt >= this.retries || !(res.status === 429 || res.status >= 500)) break;
      const after = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 ? Math.min(after, 10) * 1000 : 500 * 2 ** attempt));
    }
    if (!res.ok) throw new RpcError(`${method}: HTTP ${res.status}`);
    const j = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: { logs?: string[] } } };
    if (j.error) throw new RpcError(`${method}: ${j.error.message}`, j.error.code, j.error.data?.logs ?? []);
    return j.result as T;
  }

  private static decode(v: { owner: string; lamports: number; data: [string, string]; executable: boolean } | null): AccountInfo | null {
    if (!v) return null;
    return { owner: v.owner, lamports: v.lamports, data: fromBase64(v.data[0]), executable: v.executable };
  }

  async getAccountInfo(address: string): Promise<AccountInfo | null> {
    const r = await this.call<{ value: Parameters<typeof JsonRpc.decode>[0] }>("getAccountInfo", [address, { encoding: "base64", commitment: this.commitment }]);
    return JsonRpc.decode(r.value);
  }

  async getMultipleAccounts(addresses: string[]): Promise<(AccountInfo | null)[]> {
    const out: (AccountInfo | null)[] = [];
    for (let i = 0; i < addresses.length; i += 100) {
      const r = await this.call<{ value: Parameters<typeof JsonRpc.decode>[0][] }>("getMultipleAccounts", [addresses.slice(i, i + 100), { encoding: "base64", commitment: this.commitment }]);
      out.push(...r.value.map(JsonRpc.decode));
    }
    return out;
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return (await this.call<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: this.commitment }])).value;
  }

  async getSlot(): Promise<number> {
    return this.call<number>("getSlot", [{ commitment: this.commitment }]);
  }

  async getBalance(address: string): Promise<number> {
    return (await this.call<{ value: number }>("getBalance", [address, { commitment: this.commitment }])).value;
  }

  async getTokenBalance(tokenAccount: string): Promise<bigint | null> {
    try {
      return BigInt((await this.call<{ value: { amount: string } }>("getTokenAccountBalance", [tokenAccount, { commitment: this.commitment }])).value.amount);
    } catch (e) {
      if (e instanceof RpcError) return null;
      throw e;
    }
  }

  async getMinimumBalanceForRentExemption(len: number): Promise<number> {
    return this.call<number>("getMinimumBalanceForRentExemption", [len]);
  }

  async requestAirdrop(address: string, lamports: number): Promise<string> {
    return this.call<string>("requestAirdrop", [address, lamports, { commitment: this.commitment }]);
  }

  async sendTransaction(wire: Uint8Array): Promise<string> {
    return this.call<string>("sendTransaction", [toBase64(wire), { encoding: "base64", preflightCommitment: this.commitment }]);
  }

  async confirm(signature: string, timeoutMs = 60_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const r = await this.call<{ value: ({ err: unknown; confirmationStatus: string | null } | null)[] }>("getSignatureStatuses", [[signature], { searchTransactionHistory: false }]);
      const s = r.value[0];
      if (s?.err) throw new RpcError(`transaction ${signature} failed: ${JSON.stringify(s.err)}`);
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
      await new Promise((res) => setTimeout(res, 800));
    }
    throw new RpcError(`transaction ${signature} not confirmed within ${timeoutMs} ms`);
  }
}

/** Build, sign, send and confirm. Returns the signature. */
export async function sendAndConfirm(rpc: SolanaRpc, feePayer: TxSigner, instructions: Instruction[], cosigners: TxSigner[] = []): Promise<string> {
  const { blockhash } = await rpc.getLatestBlockhash();
  const { wire } = await buildTransaction(feePayer, instructions, blockhash, cosigners);
  if (wire.length > MAX_TX_BYTES) throw new Error(`transaction is ${wire.length} bytes, over ${MAX_TX_BYTES}`);
  const sig = await rpc.sendTransaction(wire);
  await rpc.confirm(sig);
  return sig;
}

/** The program's custom error code from an RPC error, if any. */
export function customErrorCode(err: unknown): number | null {
  const text = err instanceof RpcError ? `${err.message} ${err.logs.join(" ")}` : String(err);
  const m = text.match(/custom program error: 0x([0-9a-f]+)/i) ?? text.match(/"Custom":(\d+)/);
  if (!m) return null;
  return m[0].toLowerCase().startsWith("custom") ? parseInt(m[1]!, 16) : Number(m[1]);
}

// ---------------------------------------------------------------- decoding client-built transactions

export interface DecodedInstruction {
  programIndex: number;
  accounts: number[];
  data: Uint8Array;
}

export interface DecodedTransaction {
  /** The exact wire bytes. */
  wire: Uint8Array;
  version: "legacy" | number;
  signatures: Uint8Array[];
  /** The message bytes the signatures cover. */
  message: Uint8Array;
  numRequiredSignatures: number;
  numReadonlySigned: number;
  numReadonlyUnsigned: number;
  keys: string[];
  recentBlockhash: string;
  instructions: DecodedInstruction[];
  lookupTables: number;
  /** Offset of the first signature in `wire` (after the compact-u16 count). */
  sigOffset: number;
}

class Reader {
  at = 0;
  constructor(readonly b: Uint8Array) {}
  byte(): number {
    if (this.at >= this.b.length) throw new RangeError("transaction truncated");
    return this.b[this.at++]!;
  }
  bytes(n: number): Uint8Array {
    if (this.at + n > this.b.length) throw new RangeError("transaction truncated");
    const out = this.b.slice(this.at, this.at + n);
    this.at += n;
    return out;
  }
  compact(): number {
    let v = 0;
    for (let shift = 0; shift < 21; shift += 7) {
      const x = this.byte();
      v |= (x & 0x7f) << shift;
      if (!(x & 0x80)) return v;
    }
    throw new RangeError("bad compact-u16");
  }
}

/** Parse a legacy or versioned transaction. Throws on any malformed or trailing bytes. */
export function decodeTransaction(wire: Uint8Array): DecodedTransaction {
  const r = new Reader(wire);
  const nSigs = r.compact();
  const sigOffset = r.at;
  const signatures = Array.from({ length: nSigs }, () => r.bytes(64));
  const msgStart = r.at;
  let version: "legacy" | number = "legacy";
  const first = wire[r.at];
  if (first !== undefined && first & 0x80) {
    version = r.byte() & 0x7f;
    if (version !== 0) throw new RangeError(`unsupported message version ${version}`);
  }
  const numRequiredSignatures = r.byte();
  const numReadonlySigned = r.byte();
  const numReadonlyUnsigned = r.byte();
  const keys = Array.from({ length: r.compact() }, () => encodeBase58(r.bytes(32)));
  const recentBlockhash = encodeBase58(r.bytes(32));
  const instructions = Array.from({ length: r.compact() }, () => {
    const programIndex = r.byte();
    const accounts = Array.from(r.bytes(r.compact()));
    const data = r.bytes(r.compact());
    return { programIndex, accounts, data };
  });
  let lookupTables = 0;
  if (version === 0) {
    lookupTables = r.compact();
    for (let i = 0; i < lookupTables; i++) {
      r.bytes(32);
      r.bytes(r.compact());
      r.bytes(r.compact());
    }
  }
  if (r.at !== wire.length) throw new RangeError("trailing bytes after the transaction message");
  if (nSigs !== numRequiredSignatures) throw new RangeError(`${nSigs} signatures for ${numRequiredSignatures} required signers`);
  for (const ix of instructions) {
    if (ix.programIndex >= keys.length || ix.accounts.some((a) => a >= keys.length)) throw new RangeError("instruction references an account outside the static keys");
  }
  return { wire, version, signatures, message: wire.slice(msgStart), numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned, keys, recentBlockhash, instructions, lookupTables, sigOffset };
}

export function isWritableIndex(tx: DecodedTransaction, i: number): boolean {
  if (i < tx.numRequiredSignatures) return i < tx.numRequiredSignatures - tx.numReadonlySigned;
  return i < tx.keys.length - tx.numReadonlyUnsigned;
}

/** Add `signer`'s signature in its slot and return the new wire bytes. */
export async function cosignTransaction(tx: DecodedTransaction, signer: TxSigner): Promise<Uint8Array> {
  const slot = tx.keys.slice(0, tx.numRequiredSignatures).indexOf(signer.publicKey);
  if (slot < 0) throw new Error(`${signer.publicKey} is not a required signer of this transaction`);
  const sig = await signer.sign(tx.message);
  const out = tx.wire.slice();
  out.set(sig, tx.sigOffset + 64 * slot);
  return out;
}

export function verifySignatureAt(tx: DecodedTransaction, slot: number): boolean {
  const sig = tx.signatures[slot];
  const key = tx.keys[slot];
  if (!sig || !key || sig.every((b) => b === 0)) return false;
  try {
    return ed25519.verify(sig, tx.message, pubkeyBytes(key));
  } catch {
    return false;
  }
}
