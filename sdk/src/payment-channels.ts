/**
 * Client for the Solana Foundation payment-channels program (github.com/solana-foundation/payment-channels), the
 * audited channel program that x402 `upto` and MPP `session` settle on. CUSP's spot lane takes buyer payments
 * through it. Import from "@cusp/sdk/payment-channels".
 *
 * Everything here follows the program's own reference (docs/003-program-instructions.md and the Pinocchio source at
 * commit ab36e9b): one-byte instruction discriminators, a fixed 256-byte `Channel` account, a 50-byte voucher read
 * from the canonical 162-byte Ed25519 precompile instruction placed immediately before `settle` / `settleAndSeal`.
 */
import { sha256 } from "@noble/hashes/sha256";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  Ed25519Program,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";

import { sign, verify, type SigningKey } from "./crypto";

/** The program id, live on mainnet (deployed at slot 431,447,053; checked 2026-12-12). */
export const PAYMENT_CHANNELS_PROGRAM_ID = new PublicKey("CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX");

/**
 * SHA-256 of the program binary served by mainnet, as written by
 * `solana program dump CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX` on 2026-12-12 (66,240 bytes). The localnet
 * harness refuses to run against any other binary, so its results speak for the program buyers actually use.
 */
export const PAYMENT_CHANNELS_MAINNET_SO_SHA256 = "e85f751cc886752d63d054c365bdd747d996f22dd48c30f3f1060532b2b25e17";

/** `TREASURY_OWNER` compiled into the mainnet-beta build (constants.rs). `distribute` sweeps dust to its USDC ATA. */
export const PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER = new PublicKey("Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP");

export const CHANNEL_ACCOUNT_LEN = 256;
export const VOUCHER_PAYLOAD_LEN = 50;
export const VOUCHER_MAGIC = Uint8Array.from([0x56, 0x01]);
/** `open` accepts only `open_slot` within this many slots of the current slot. */
export const OPEN_SLOT_WINDOW = 1_500n;

export const PC_IX = {
  open: 1,
  settle: 2,
  topUp: 3,
  settleAndSeal: 4,
  requestClose: 5,
  seal: 6,
  distribute: 7,
  withdrawPayer: 8,
  reclaim: 9,
} as const;

export enum PcChannelStatus {
  Open = 0,
  Sealed = 1,
  Closing = 2,
  Distributed = 3,
}

/** Program error codes the harness and the settler act on (errors.rs). */
export const PC_ERRORS: Record<number, string> = {
  2: "InvalidChannelStatus",
  6: "InvalidChannelPayee",
  201: "GracePeriodMustBeNonZero",
  230: "MissingEd25519Verification",
  232: "VoucherChannelMismatch",
  233: "VoucherExpired",
  234: "VoucherWatermarkNotMonotonic",
  235: "VoucherOverDeposit",
  237: "VoucherSignerMismatch",
  2001: "PayerPayeeMustDiffer",
  2003: "OpenSlotOutOfWindow",
  2201: "SealGracePeriodNotElapsed",
  2300: "PayerAlreadyWithdrawn",
  2407: "InvalidDistributionHash",
  2408: "NothingToDistribute",
};

export interface SplitEntry {
  recipient: PublicKey;
  bps: number;
}

/** A decoded `Channel` account (state/channel.rs, `repr(C)`, 256 bytes). */
export interface PcChannel {
  discriminator: number;
  version: number;
  bump: number;
  status: PcChannelStatus;
  salt: bigint;
  deposit: bigint;
  settled: bigint;
  payoutWatermark: bigint;
  closureStartedAt: bigint;
  payerWithdrawnAt: bigint;
  gracePeriod: number;
  distributionHash: Uint8Array;
  payer: PublicKey;
  payee: PublicKey;
  authorizedSigner: PublicKey;
  mint: PublicKey;
  rentPayer: PublicKey;
  openSlot: bigint;
}

export function decodePcChannel(data: Uint8Array): PcChannel {
  if (data.length !== CHANNEL_ACCOUNT_LEN) throw new Error(`channel account is ${data.length} bytes, expected ${CHANNEL_ACCOUNT_LEN}`);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => new PublicKey(data.slice(at, at + 32));
  if (data[0] !== 1) throw new Error(`not a Channel account (discriminator ${data[0]})`);
  return {
    discriminator: data[0],
    version: data[1]!,
    bump: data[2]!,
    status: data[3] as PcChannelStatus,
    salt: v.getBigUint64(4, true),
    deposit: v.getBigUint64(12, true),
    settled: v.getBigUint64(20, true),
    payoutWatermark: v.getBigUint64(28, true),
    closureStartedAt: v.getBigInt64(36, true),
    payerWithdrawnAt: v.getBigInt64(44, true),
    gracePeriod: v.getUint32(52, true),
    distributionHash: data.slice(56, 88),
    payer: key(88),
    payee: key(120),
    authorizedSigner: key(152),
    mint: key(184),
    rentPayer: key(216),
    openSlot: v.getBigUint64(248, true),
  };
}

const u8 = (n: number) => Uint8Array.of(n);
function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}
function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
function u64(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}
function i64(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
}
function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The distribution preimage: `count (u32 LE) || (recipient || bps u16 LE) × count`. */
export function encodeSplits(entries: SplitEntry[]): Uint8Array {
  return cat(u32(entries.length), ...entries.map((e) => cat(e.recipient.toBytes(), u16(e.bps))));
}

export function splitsHash(entries: SplitEntry[]): Uint8Array {
  return sha256(encodeSplits(entries));
}

/** sha256 of the empty preimage: a channel whose whole settled amount goes to the payee. */
export const EMPTY_SPLITS_HASH = splitsHash([]);

export interface ChannelSeeds {
  payer: PublicKey;
  payee: PublicKey;
  mint: PublicKey;
  authorizedSigner: PublicKey;
  salt: bigint;
  openSlot: bigint;
}

export function pcChannelPda(s: ChannelSeeds, programId = PAYMENT_CHANNELS_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("channel"), s.payer.toBuffer(), s.payee.toBuffer(), s.mint.toBuffer(), s.authorizedSigner.toBuffer(), Buffer.from(u64(s.salt)), Buffer.from(u64(s.openSlot))],
    programId,
  );
}

export function pcEventAuthority(programId = PAYMENT_CHANNELS_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("event_authority")], programId)[0];
}

// ---------------------------------------------------------------- vouchers

/** The 50 signed bytes: magic `56 01` || channel || cumulative (u64 LE) || expires_at (i64 LE, 0 = never). */
export function pcVoucherPayload(channel: PublicKey, cumulative: bigint, expiresAt = 0n): Uint8Array {
  return cat(VOUCHER_MAGIC, channel.toBytes(), u64(cumulative), i64(expiresAt));
}

export interface PcVoucher {
  channel: string;
  /** Cumulative base units (micro-USDC for USDC channels), as a decimal string. */
  cumulative: string;
  expiresAt: string;
  signer: string;
  /** Hex ed25519 signature over `pcVoucherPayload`. */
  signature: string;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export function signPcVoucher(key: SigningKey, channel: PublicKey, cumulative: bigint, expiresAt = 0n): PcVoucher {
  const sig = sign(key, pcVoucherPayload(channel, cumulative, expiresAt));
  return { channel: channel.toBase58(), cumulative: cumulative.toString(), expiresAt: expiresAt.toString(), signer: key.publicKey.toBase58(), signature: hex(sig) };
}

export function verifyPcVoucher(v: PcVoucher): boolean {
  if (!/^[0-9a-f]{128}$/.test(v.signature)) return false;
  return verify(new PublicKey(v.signer), pcVoucherPayload(new PublicKey(v.channel), BigInt(v.cumulative), BigInt(v.expiresAt)), Buffer.from(v.signature, "hex"));
}

/** The canonical single-signature Ed25519 precompile instruction carrying a voucher (162 bytes of data). */
export function voucherVerifyIx(v: PcVoucher): TransactionInstruction {
  const ix = Ed25519Program.createInstructionWithPublicKey({
    publicKey: new PublicKey(v.signer).toBytes(),
    message: pcVoucherPayload(new PublicKey(v.channel), BigInt(v.cumulative), BigInt(v.expiresAt)),
    signature: Buffer.from(v.signature, "hex"),
  });
  if (ix.data.length !== 16 + 32 + 64 + VOUCHER_PAYLOAD_LEN) throw new Error(`unexpected Ed25519 ix length ${ix.data.length}`);
  return ix;
}

// ---------------------------------------------------------------- instructions

const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });

export interface OpenParams extends ChannelSeeds {
  rentPayer: PublicKey;
  deposit: bigint;
  gracePeriod: number;
  splits?: SplitEntry[];
  tokenProgram?: PublicKey;
  programId?: PublicKey;
}

export function openIx(p: OpenParams): { ix: TransactionInstruction; channel: PublicKey } {
  const programId = p.programId ?? PAYMENT_CHANNELS_PROGRAM_ID;
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM_ID;
  const [channel] = pcChannelPda(p, programId);
  const data = cat(u8(PC_IX.open), u64(p.salt), u64(p.deposit), u32(p.gracePeriod), u64(p.openSlot), encodeSplits(p.splits ?? []));
  const ix = new TransactionInstruction({
    programId,
    data: Buffer.from(data),
    keys: [
      w(p.payer, true),
      w(p.rentPayer, true),
      r(p.payee),
      r(p.mint),
      r(p.authorizedSigner),
      w(channel),
      w(getAssociatedTokenAddressSync(p.mint, p.payer, true, tokenProgram)),
      w(getAssociatedTokenAddressSync(p.mint, channel, true, tokenProgram)),
      r(tokenProgram),
      r(SystemProgram.programId),
      r(SYSVAR_RENT_PUBKEY),
      r(ASSOCIATED_TOKEN_PROGRAM_ID),
      r(pcEventAuthority(programId)),
      r(programId),
    ],
  });
  return { ix, channel };
}

/** `[Ed25519 verify, settle]`: the voucher must sit immediately before `settle`. Permissionless. */
export function settleIxs(v: PcVoucher, programId = PAYMENT_CHANNELS_PROGRAM_ID): TransactionInstruction[] {
  return [
    voucherVerifyIx(v),
    new TransactionInstruction({ programId, data: Buffer.from([PC_IX.settle]), keys: [w(new PublicKey(v.channel)), r(SYSVAR_INSTRUCTIONS_PUBKEY)] }),
  ];
}

/** Payee-signed seal, optionally applying a final voucher. Works from OPEN and from CLOSING (mid-grace). */
export function settleAndSealIxs(channel: PublicKey, payee: PublicKey, voucher: PcVoucher | null, programId = PAYMENT_CHANNELS_PROGRAM_ID): TransactionInstruction[] {
  const seal = new TransactionInstruction({
    programId,
    data: Buffer.from([PC_IX.settleAndSeal, voucher ? 1 : 0]),
    keys: [r(payee, true), w(channel), r(SYSVAR_INSTRUCTIONS_PUBKEY)],
  });
  return voucher ? [voucherVerifyIx(voucher), seal] : [seal];
}

export function requestCloseIx(channel: PublicKey, payer: PublicKey, programId = PAYMENT_CHANNELS_PROGRAM_ID): TransactionInstruction {
  return new TransactionInstruction({ programId, data: Buffer.from([PC_IX.requestClose]), keys: [r(payer, true), w(channel)] });
}

export function sealIx(channel: PublicKey, programId = PAYMENT_CHANNELS_PROGRAM_ID): TransactionInstruction {
  return new TransactionInstruction({ programId, data: Buffer.from([PC_IX.seal]), keys: [w(channel)] });
}

export function topUpIx(channel: PublicKey, payer: PublicKey, mint: PublicKey, amount: bigint, tokenProgram = TOKEN_PROGRAM_ID, programId = PAYMENT_CHANNELS_PROGRAM_ID): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    data: Buffer.from(cat(u8(PC_IX.topUp), u64(amount))),
    keys: [
      w(payer, true),
      w(channel),
      w(getAssociatedTokenAddressSync(mint, payer, true, tokenProgram)),
      w(getAssociatedTokenAddressSync(mint, channel, true, tokenProgram)),
      r(mint),
      r(tokenProgram),
    ],
  });
}

export interface DistributeParams {
  channel: PublicKey;
  state: Pick<PcChannel, "payer" | "payee" | "rentPayer" | "mint">;
  splits?: SplitEntry[];
  treasuryOwner?: PublicKey;
  tokenProgram?: PublicKey;
  programId?: PublicKey;
}

/** Permissionless. Pays settled deltas; from SEALED also refunds the payer and closes the escrow. */
export function distributeIx(p: DistributeParams): TransactionInstruction {
  const programId = p.programId ?? PAYMENT_CHANNELS_PROGRAM_ID;
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM_ID;
  const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(p.state.mint, owner, true, tokenProgram);
  const splits = p.splits ?? [];
  return new TransactionInstruction({
    programId,
    data: Buffer.from(cat(u8(PC_IX.distribute), encodeSplits(splits))),
    keys: [
      w(p.channel),
      w(p.state.payer),
      w(p.state.rentPayer),
      w(ata(p.channel)),
      w(ata(p.state.payer)),
      w(ata(p.state.payee)),
      w(ata(p.treasuryOwner ?? PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER)),
      r(p.state.mint),
      r(tokenProgram),
      r(pcEventAuthority(programId)),
      r(programId),
      ...splits.map((s) => w(ata(s.recipient))),
    ],
  });
}

export function withdrawPayerIx(channel: PublicKey, payer: PublicKey, mint: PublicKey, tokenProgram = TOKEN_PROGRAM_ID, programId = PAYMENT_CHANNELS_PROGRAM_ID): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    data: Buffer.from([PC_IX.withdrawPayer]),
    keys: [
      r(payer, true),
      w(channel),
      w(getAssociatedTokenAddressSync(mint, channel, true, tokenProgram)),
      w(getAssociatedTokenAddressSync(mint, payer, true, tokenProgram)),
      r(mint),
      r(tokenProgram),
    ],
  });
}

/** The program's custom error code from a failed transaction's logs or error object, if any. */
export function pcErrorCode(err: unknown): number | null {
  const text = err instanceof Error ? `${err.message} ${JSON.stringify((err as { logs?: string[] }).logs ?? [])}` : String(err);
  const m = text.match(/custom program error: 0x([0-9a-f]+)/i) ?? text.match(/"Custom":(\d+)/);
  if (!m) return null;
  return m[0].startsWith("custom") ? parseInt(m[1]!, 16) : Number(m[1]);
}

// The web3.js pieces a settler needs to build and send these instructions, so callers share one copy of the library.
export { ComputeBudgetProgram, sendAndConfirmTransaction, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
export { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
