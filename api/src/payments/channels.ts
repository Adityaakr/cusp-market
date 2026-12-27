/**
 * The Solana Foundation payment-channels program (`CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`), unchanged and
 * audited, without web3.js: account decoding, addresses and every instruction the hub uses. Layouts follow the
 * program's docs/003-program-instructions.md at ab36e9b and are checked byte for byte against the SDK's web3.js
 * client (`sdk/src/payment-channels.ts`) in `test/payments/channels.test.ts`.
 */
import { sha256 } from "@noble/hashes/sha256";
import { hexToBytes } from "@noble/hashes/utils";

import { encodeBase58 } from "@cusp/sdk/base58";

import { voucherPayload, VOUCHER_PAYLOAD_LEN } from "./voucher";

import {
  associatedTokenAddress,
  ATA_PROGRAM,
  concat,
  ED25519_PROGRAM,
  findProgramAddress,
  pubkeyBytes,
  SYSTEM_PROGRAM,
  SYSVAR_INSTRUCTIONS,
  SYSVAR_RENT,
  TOKEN_PROGRAM,
  u16le,
  u32le,
  u64le,
  u8,
  type AccountMeta,
  type Instruction,
} from "./solana";
import type { ChannelVoucher } from "./types";

export const PAYMENT_CHANNELS_PROGRAM = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
/** `TREASURY_OWNER` compiled into each cluster's build; `distribute` sweeps dust to its ATA (error 0x961 if wrong). */
export const TREASURY_OWNER = {
  mainnet: "Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP",
  devnet: "4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap",
} as const;
export const CHANNEL_ACCOUNT_LEN = 256;
/** `open` accepts `open_slot` only within this many slots of the current slot. */
export const OPEN_SLOT_WINDOW = 1_500n;

export const PC_IX = { open: 1, settle: 2, topUp: 3, settleAndSeal: 4, requestClose: 5, seal: 6, distribute: 7, withdrawPayer: 8, reclaim: 9 } as const;

export type PcStatus = "open" | "sealed" | "closing" | "distributed";
const STATUS: PcStatus[] = ["open", "sealed", "closing", "distributed"];

export const PC_ERRORS: Record<number, string> = {
  2: "InvalidChannelStatus",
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
  2401: "TreasuryAccountMismatch",
  2407: "InvalidDistributionHash",
  2408: "NothingToDistribute",
};

export interface SplitEntry {
  recipient: string;
  bps: number;
}

export interface PcChannel {
  status: PcStatus;
  salt: bigint;
  deposit: bigint;
  settled: bigint;
  payoutWatermark: bigint;
  closureStartedAt: bigint;
  payerWithdrawnAt: bigint;
  gracePeriod: number;
  distributionHash: Uint8Array;
  payer: string;
  payee: string;
  authorizedSigner: string;
  mint: string;
  rentPayer: string;
  openSlot: bigint;
}

export function decodeChannel(data: Uint8Array): PcChannel {
  if (data.length !== CHANNEL_ACCOUNT_LEN) throw new Error(`channel account is ${data.length} bytes, expected ${CHANNEL_ACCOUNT_LEN}`);
  if (data[0] !== 1) throw new Error(`not a Channel account (discriminator ${data[0]})`);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => encodeBase58(data.slice(at, at + 32));
  return {
    status: STATUS[data[3]!] ?? "open",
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

export function encodeSplits(entries: SplitEntry[]): Uint8Array {
  return concat(u32le(entries.length), ...entries.map((e) => concat(pubkeyBytes(e.recipient), u16le(e.bps))));
}

export function splitsHash(entries: SplitEntry[]): Uint8Array {
  return sha256(encodeSplits(entries));
}

export interface ChannelSeeds {
  payer: string;
  payee: string;
  mint: string;
  authorizedSigner: string;
  salt: bigint;
  openSlot: bigint;
}

export function channelAddress(s: ChannelSeeds, programId = PAYMENT_CHANNELS_PROGRAM): [string, number] {
  return findProgramAddress(
    [new TextEncoder().encode("channel"), pubkeyBytes(s.payer), pubkeyBytes(s.payee), pubkeyBytes(s.mint), pubkeyBytes(s.authorizedSigner), u64le(s.salt), u64le(s.openSlot)],
    programId,
  );
}

export function eventAuthority(programId = PAYMENT_CHANNELS_PROGRAM): string {
  return findProgramAddress([new TextEncoder().encode("event_authority")], programId)[0];
}

const w = (pubkey: string, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: string, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

/** The canonical single-signature Ed25519 precompile instruction (162 bytes) carrying a voucher. */
export function voucherVerifyIx(v: ChannelVoucher): Instruction {
  const message = voucherPayload(v.channel, BigInt(v.cumulative), BigInt(v.expiresAt));
  const header = concat(u8(1), u8(0), u16le(48), u16le(0xffff), u16le(16), u16le(0xffff), u16le(112), u16le(VOUCHER_PAYLOAD_LEN), u16le(0xffff));
  const data = concat(header, pubkeyBytes(v.signer), hexToBytes(v.signature), message);
  if (data.length !== 162) throw new Error(`unexpected Ed25519 instruction length ${data.length}`);
  return { programId: ED25519_PROGRAM, keys: [], data };
}

export interface OpenParams extends ChannelSeeds {
  rentPayer: string;
  deposit: bigint;
  gracePeriod: number;
  splits?: SplitEntry[];
  tokenProgram?: string;
  programId?: string;
}

export function openIx(p: OpenParams): { ix: Instruction; channel: string } {
  const programId = p.programId ?? PAYMENT_CHANNELS_PROGRAM;
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM;
  const [channel] = channelAddress(p, programId);
  const data = concat(u8(PC_IX.open), u64le(p.salt), u64le(p.deposit), u32le(p.gracePeriod), u64le(p.openSlot), encodeSplits(p.splits ?? []));
  return {
    channel,
    ix: {
      programId,
      data,
      keys: [
        w(p.payer, true),
        w(p.rentPayer, true),
        r(p.payee),
        r(p.mint),
        r(p.authorizedSigner),
        w(channel),
        w(associatedTokenAddress(p.mint, p.payer, tokenProgram)),
        w(associatedTokenAddress(p.mint, channel, tokenProgram)),
        r(tokenProgram),
        r(SYSTEM_PROGRAM),
        r(SYSVAR_RENT),
        r(ATA_PROGRAM),
        r(eventAuthority(programId)),
        r(programId),
      ],
    },
  };
}

/** `[Ed25519 verify, settle]`: the voucher must sit immediately before `settle`. Permissionless. */
export function settleIxs(v: ChannelVoucher, programId = PAYMENT_CHANNELS_PROGRAM): Instruction[] {
  return [voucherVerifyIx(v), { programId, data: u8(PC_IX.settle), keys: [w(v.channel), r(SYSVAR_INSTRUCTIONS)] }];
}

/** Payee-signed seal, optionally applying a final voucher. Works from OPEN and, within the grace, from CLOSING. */
export function settleAndSealIxs(channel: string, payee: string, voucher: ChannelVoucher | null, programId = PAYMENT_CHANNELS_PROGRAM): Instruction[] {
  const seal: Instruction = { programId, data: Uint8Array.of(PC_IX.settleAndSeal, voucher ? 1 : 0), keys: [r(payee, true), w(channel), r(SYSVAR_INSTRUCTIONS)] };
  return voucher ? [voucherVerifyIx(voucher), seal] : [seal];
}

export function requestCloseIx(channel: string, payer: string, programId = PAYMENT_CHANNELS_PROGRAM): Instruction {
  return { programId, data: u8(PC_IX.requestClose), keys: [r(payer, true), w(channel)] };
}

export function sealIx(channel: string, programId = PAYMENT_CHANNELS_PROGRAM): Instruction {
  return { programId, data: u8(PC_IX.seal), keys: [w(channel)] };
}

export function topUpIx(channel: string, payer: string, mint: string, amount: bigint, tokenProgram = TOKEN_PROGRAM, programId = PAYMENT_CHANNELS_PROGRAM): Instruction {
  return {
    programId,
    data: concat(u8(PC_IX.topUp), u64le(amount)),
    keys: [w(payer, true), w(channel), w(associatedTokenAddress(mint, payer, tokenProgram)), w(associatedTokenAddress(mint, channel, tokenProgram)), r(mint), r(tokenProgram)],
  };
}

export interface DistributeParams {
  channel: string;
  state: Pick<PcChannel, "payer" | "payee" | "rentPayer" | "mint">;
  splits?: SplitEntry[];
  treasuryOwner: string;
  tokenProgram?: string;
  programId?: string;
}

/** Permissionless. Pays settled deltas; from SEALED also refunds the payer and closes the escrow. */
export function distributeIx(p: DistributeParams): Instruction {
  const programId = p.programId ?? PAYMENT_CHANNELS_PROGRAM;
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM;
  const ata = (owner: string) => associatedTokenAddress(p.state.mint, owner, tokenProgram);
  const splits = p.splits ?? [];
  return {
    programId,
    data: concat(u8(PC_IX.distribute), encodeSplits(splits)),
    keys: [
      w(p.channel),
      w(p.state.payer),
      w(p.state.rentPayer),
      w(ata(p.channel)),
      w(ata(p.state.payer)),
      w(ata(p.state.payee)),
      w(ata(p.treasuryOwner)),
      r(p.state.mint),
      r(tokenProgram),
      r(eventAuthority(programId)),
      r(programId),
      ...splits.map((s) => w(ata(s.recipient))),
    ],
  };
}

export function withdrawPayerIx(channel: string, payer: string, mint: string, tokenProgram = TOKEN_PROGRAM, programId = PAYMENT_CHANNELS_PROGRAM): Instruction {
  return {
    programId,
    data: u8(PC_IX.withdrawPayer),
    keys: [r(payer, true), w(channel), w(associatedTokenAddress(mint, channel, tokenProgram)), w(associatedTokenAddress(mint, payer, tokenProgram)), r(mint), r(tokenProgram)],
  };
}

/** Permissionless, once `open_slot` is out of the window: frees a DISTRIBUTED channel and returns its rent. */
export function reclaimIx(channel: string, rentPayer: string, programId = PAYMENT_CHANNELS_PROGRAM): Instruction {
  return { programId, data: u8(PC_IX.reclaim), keys: [w(channel), w(rentPayer)] };
}
