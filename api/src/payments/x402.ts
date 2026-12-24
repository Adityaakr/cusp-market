/**
 * x402 v2 on Solana, `exact` scheme (x402-foundation specs/schemes/exact/scheme_exact_svm.md), self-sponsored: CUSP is
 * the sponsor and signs as fee payer only after the static checks of the spec's Path 1 pass. The client pays a fixed
 * price (the request's ceiling) with one `TransferChecked` to the vault's token account; the front door bills that
 * amount through a fixed-price hold, so the ledger and the chain agree.
 *
 * Not accepted (fail closed): address lookup tables, version-1 messages, smart-wallet CPIs (Path 2), splits, ATA
 * creation, any program other than Compute Budget, SPL Token `TransferChecked`, Memo and Lighthouse assertions.
 */
import { decodeBase58 } from "@cusp/sdk/base58";
import { bytesToHex } from "@noble/hashes/utils";

import { channelAddress, OPEN_SLOT_WINDOW } from "./channels";
import { associatedTokenAddress, COMPUTE_BUDGET_PROGRAM, decodeTransaction, MAX_TX_BYTES, TOKEN_PROGRAM, verifySignatureAt, type DecodedTransaction } from "./solana";
import type { ChannelVoucher } from "./types";
import { b64, decodeOpenTx, fromB64, OpenTxError, utf8, type DecodedOpen } from "./wire";

export const X402_PAYMENT_REQUIRED = "payment-required";
export const X402_PAYMENT_SIGNATURE = "payment-signature";
export const X402_PAYMENT_RESPONSE = "payment-response";
export const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const SOLANA_DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
/** 5 lamports per compute unit, the spec's default `maxPriorityFeeMicroLamports`. */
const MAX_CU_PRICE_MICROLAMPORTS = 5_000_000n;
const MAX_CU_LIMIT = 400_000;

export interface ExactTerms {
  network: string;
  asset: string;
  decimals: number;
  /** The merchant: the vault owner. */
  payTo: string;
  /** CUSP's sponsor key (the lifecycle key). */
  feePayer: string;
  maxTimeoutSeconds: number;
}

export interface ExactRequirements {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { feePayer: string; recentBlockhash?: string; lastValidBlockHeight?: string; transactionVersions: number[] };
}

export function exactRequirements(t: ExactTerms, amount: bigint, hints?: { blockhash: string; lastValidBlockHeight: number }): ExactRequirements {
  return {
    scheme: "exact",
    network: t.network,
    amount: amount.toString(),
    asset: t.asset,
    payTo: t.payTo,
    maxTimeoutSeconds: t.maxTimeoutSeconds,
    extra: { feePayer: t.feePayer, ...(hints ? { recentBlockhash: hints.blockhash, lastValidBlockHeight: String(hints.lastValidBlockHeight) } : {}), transactionVersions: [0] },
  };
}

export function paymentRequired(url: string, description: string, accepts: unknown[], error = "PAYMENT-SIGNATURE header is required") {
  return { x402Version: 2, error, resource: { url, description, mimeType: "application/json" }, accepts };
}

export const encodeHeader = (v: unknown) => b64(JSON.stringify(v));

export class X402Error extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PaymentPayload {
  x402Version: number;
  accepted: { scheme: string; network: string; amount: string; asset: string; payTo: string; extra?: Record<string, unknown> };
  payload: Record<string, unknown>;
}

export function parsePaymentHeader(header: string): PaymentPayload {
  let p: PaymentPayload;
  try {
    p = JSON.parse(utf8(fromB64(header.trim())));
  } catch {
    throw new X402Error("invalid_payload", "PAYMENT-SIGNATURE is not base64 JSON");
  }
  if (!p || p.x402Version !== 2 || typeof p.accepted !== "object" || !p.accepted || typeof p.payload !== "object" || !p.payload) throw new X402Error("invalid_payload", "not an x402 v2 PaymentPayload");
  return p;
}

export interface VerifiedExact {
  tx: DecodedTransaction;
  payer: string;
  amount: bigint;
  /** The client's signature: the duplicate-settlement key. */
  clientSignature: string;
}

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Path 1 static verification of an `exact` payment (spec §2.1 and §3.1) against CUSP's own terms. */
export function verifyExact(p: PaymentPayload, terms: ExactTerms, amount: bigint): VerifiedExact {
  const a = p.accepted;
  if (a.scheme !== "exact") throw new X402Error("unsupported_scheme", `scheme ${a.scheme} is not exact`);
  if (a.network !== terms.network || a.asset !== terms.asset || a.payTo !== terms.payTo || a.amount !== amount.toString() || a.extra?.feePayer !== terms.feePayer) {
    throw new X402Error("invalid_exact_svm_payload_requirements_mismatch", "the accepted requirements are not the ones offered for this request");
  }
  const raw = p.payload.transaction;
  if (typeof raw !== "string") throw new X402Error("invalid_exact_svm_payload_transaction", "payload.transaction is missing");
  let tx: DecodedTransaction;
  try {
    tx = decodeTransaction(fromB64(raw));
  } catch (e) {
    throw new X402Error("invalid_exact_svm_payload_transaction", `transaction does not decode: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (tx.wire.length > MAX_TX_BYTES) throw new X402Error("invalid_exact_svm_payload_transaction", `transaction exceeds ${MAX_TX_BYTES} bytes`);
  if (tx.version !== 0 && tx.version !== "legacy") throw new X402Error("unsupported_transaction_version", `message version ${tx.version} is not accepted`);
  if (tx.lookupTables) throw new X402Error("smart_wallet_alt_resolution_not_available", "address lookup tables are not accepted");
  const keys = tx.keys;
  if (keys[0] !== terms.feePayer) throw new X402Error("invalid_exact_svm_payload_fee_payer", `fee payer is ${keys[0]}, expected ${terms.feePayer}`);

  let stage = 0; // 0 start, 1 limit, 2 price, 3 transfer, 4 memo
  let transfer: { accounts: number[]; data: Uint8Array } | null = null;
  for (const ix of tx.instructions) {
    const program = keys[ix.programIndex]!;
    if (program === terms.feePayer || ix.accounts.some((i) => keys[i] === terms.feePayer)) throw new X402Error("invalid_exact_svm_payload_fee_payer_not_isolated", "the fee payer appears in an instruction");
    const d = ix.data;
    if (program === LIGHTHOUSE_PROGRAM) {
      if (d.length === 0 || d[0]! < 2 || d[0]! > 17) throw new X402Error("invalid_exact_svm_payload_invalid_lighthouse_instruction", "only Lighthouse assertions are accepted");
      continue;
    }
    if (program === COMPUTE_BUDGET_PROGRAM && d[0] === 2 && d.length === 5) {
      if (stage >= 1) throw new X402Error("invalid_exact_svm_payload_transaction_instructions_order", "SetComputeUnitLimit out of order");
      if (dv(d).getUint32(1, true) > MAX_CU_LIMIT) throw new X402Error("invalid_exact_svm_payload_compute_limit", `compute-unit limit above ${MAX_CU_LIMIT}`);
      stage = 1;
    } else if (program === COMPUTE_BUDGET_PROGRAM && d[0] === 3 && d.length === 9) {
      if (stage >= 2) throw new X402Error("invalid_exact_svm_payload_transaction_instructions_order", "SetComputeUnitPrice out of order");
      if (dv(d).getBigUint64(1, true) > MAX_CU_PRICE_MICROLAMPORTS) throw new X402Error("invalid_exact_svm_payload_compute_price", "compute-unit price above 5 lamports per CU");
      stage = 2;
    } else if (program === TOKEN_PROGRAM && d[0] === 12 && d.length === 10) {
      if (stage >= 3) throw new X402Error("invalid_exact_svm_payload_transaction_instructions_order", "more than one TransferChecked");
      transfer = { accounts: ix.accounts, data: d };
      stage = 3;
    } else if (program === MEMO_PROGRAM) {
      if (stage < 3) throw new X402Error("invalid_exact_svm_payload_transaction_instructions_order", "Memo before the transfer");
      stage = 4;
    } else {
      throw new X402Error("invalid_exact_svm_payload_unknown_instruction", `instruction to ${program} is not accepted`);
    }
  }
  if (!transfer) throw new X402Error("invalid_exact_svm_payload_no_transfer_instruction", "no TransferChecked");
  if (transfer.accounts.length !== 4) throw new X402Error("invalid_exact_svm_payload_transaction", "TransferChecked must have 4 accounts");
  const [source, mint, destination, authority] = transfer.accounts.map((i) => keys[i]!) as [string, string, string, string];
  const paid = dv(transfer.data).getBigUint64(1, true);
  const decimals = transfer.data[9];
  if (mint !== terms.asset || decimals !== terms.decimals) throw new X402Error("invalid_exact_svm_payload_mint", "transfer is not of the required asset");
  if (destination !== associatedTokenAddress(terms.asset, terms.payTo)) throw new X402Error("invalid_exact_svm_payload_recipient", "transfer destination is not payTo's token account");
  if (paid < amount) throw new X402Error("invalid_exact_svm_payload_amount", `transfer of ${paid} is below ${amount}`);
  if (source === destination) throw new X402Error("invalid_exact_svm_payload_transaction", "transfer source is the destination");

  const signers = keys.slice(0, tx.numRequiredSignatures);
  if (signers.length !== 2 || signers[0] !== terms.feePayer || signers[1] !== authority) throw new X402Error("invalid_exact_svm_payload_signers", "required signers must be exactly the fee payer and the transfer authority");
  if (!verifySignatureAt(tx, 1)) throw new X402Error("invalid_exact_svm_payload_signature", "the payer's signature is missing or invalid");
  return { tx, payer: authority, amount: paid, clientSignature: encodeSig(tx.signatures[1]!) };
}

function encodeSig(sig: Uint8Array): string {
  let h = "";
  for (const b of sig) h += b.toString(16).padStart(2, "0");
  return h;
}

export function settlementResponse(success: boolean, payer: string, transaction: string, network: string, amount: bigint, errorReason?: string): string {
  return encodeHeader({ success, payer, transaction, network, amount: amount.toString(), ...(errorReason ? { errorReason } : {}) });
}

// ---------------------------------------------------------------- batch-settlement (client mode)
//
// x402-foundation specs/schemes/batch-settlement/scheme_batch_settlement_svm.md, client voucher mode. The channel is
// the hub's leg-1 shape: payee and rent payer = CUSP's sponsor (the lifecycle key, zero share), one distribution entry
// of 10000 bps to payTo (the vault), authorized signer = the client's voucher key, grace = withdrawDelay. Each request
// costs exactly `amount` (the ceiling), so the front door books it as a session channel with fixed-price holds and no
// credit: the client's voucher must cover what was charged plus this request before CUSP serves.

export interface BatchTerms {
  network: string;
  asset: string;
  decimals: number;
  payTo: string;
  feePayer: string;
  receiverAuthorizer: string;
  withdrawDelay: number;
  minDeposit: bigint;
  maxTimeoutSeconds: number;
  programId?: string;
}

export function batchRequirements(t: BatchTerms, amount: bigint, hints?: { blockhash: string; lastValidBlockHeight: number; slot: number }) {
  return {
    scheme: "batch-settlement" as const,
    network: t.network,
    amount: amount.toString(),
    asset: t.asset,
    payTo: t.payTo,
    maxTimeoutSeconds: t.maxTimeoutSeconds,
    extra: {
      feePayer: t.feePayer,
      receiverAuthorizer: t.receiverAuthorizer,
      withdrawDelay: t.withdrawDelay,
      tokenProgram: TOKEN_PROGRAM,
      minDeposit: (t.minDeposit > amount ? t.minDeposit : amount).toString(),
      ...(hints ? { recentBlockhash: hints.blockhash, lastValidBlockHeight: String(hints.lastValidBlockHeight), recentSlot: hints.slot } : {}),
      transactionVersions: [0],
      maxClaimChannels: 4,
      maxSettleChannels: 4,
    },
  };
}

export interface BatchChannelConfig {
  payer: string;
  payerAuthorizer: string;
  receiver: string;
  receiverAuthorizer?: string;
  token: string;
  withdrawDelay: number;
  salt: string;
  openSlot: number;
  voucherSigner?: string;
}

export interface BatchVoucherWire {
  channelId: string;
  maxClaimableAmount: string;
  expiresAt: number;
  signature: string;
}

/** The checks every batch payload shares: the accepted terms are CUSP's, and the channel config binds them. */
export function checkBatchConfig(p: PaymentPayload, t: BatchTerms, amount: bigint): { cc: BatchChannelConfig; channel: string } {
  const a = p.accepted;
  const ex = (a.extra ?? {}) as Record<string, unknown>;
  if (a.scheme !== "batch-settlement") throw new X402Error("unsupported_scheme", `scheme ${a.scheme} is not batch-settlement`);
  if (a.network !== t.network || a.asset !== t.asset || a.payTo !== t.payTo || ex.feePayer !== t.feePayer || ex.receiverAuthorizer !== t.receiverAuthorizer || ex.withdrawDelay !== t.withdrawDelay) {
    throw new X402Error("invalid_batch_settlement_svm_requirements_mismatch", "the accepted requirements are not the ones CUSP offers");
  }
  if (p.payload.type !== "refund" && a.amount !== amount.toString()) throw new X402Error("invalid_batch_settlement_svm_requirements_mismatch", `amount ${a.amount} is not this request's price ${amount}`);
  const cc = p.payload.channelConfig as BatchChannelConfig | undefined;
  if (!cc || typeof cc.payer !== "string" || typeof cc.payerAuthorizer !== "string" || typeof cc.salt !== "string" || !Number.isSafeInteger(cc.openSlot) || cc.openSlot < 0) throw new X402Error("invalid_batch_settlement_svm_payload", "channelConfig is missing or incomplete");
  if (cc.voucherSigner !== undefined && cc.voucherSigner !== "client") throw new X402Error("invalid_batch_settlement_svm_voucher_signer", "only client voucher mode is offered");
  if (cc.receiver !== t.payTo || cc.token !== t.asset || cc.withdrawDelay !== t.withdrawDelay || (cc.receiverAuthorizer !== undefined && cc.receiverAuthorizer !== t.receiverAuthorizer)) {
    throw new X402Error("invalid_batch_settlement_svm_channel_config", "channelConfig does not bind CUSP's terms");
  }
  if (cc.payer === t.feePayer || cc.payerAuthorizer === t.feePayer) throw new X402Error("invalid_batch_settlement_svm_fee_payer_mismatch", "payer and voucher signer must not be the sponsor");
  if (!/^\d+$/.test(cc.salt)) throw new X402Error("invalid_batch_settlement_svm_channel_config", "salt must be a decimal u64");
  const [channel] = channelAddress({ payer: cc.payer, payee: t.feePayer, mint: t.asset, authorizedSigner: cc.payerAuthorizer, salt: BigInt(cc.salt), openSlot: BigInt(cc.openSlot) }, t.programId);
  return { cc, channel };
}

/** A wire voucher as the ledger's ChannelVoucher (hex signature), after the scheme's own shape rules. */
export function batchVoucher(v: unknown, channel: string, signer: string): ChannelVoucher {
  const w = v as Partial<BatchVoucherWire> | undefined;
  if (!w || w.channelId !== channel || typeof w.maxClaimableAmount !== "string" || !/^\d+$/.test(w.maxClaimableAmount) || typeof w.signature !== "string") throw new X402Error("invalid_batch_settlement_svm_voucher", "voucher is missing or not for this channel");
  if (w.expiresAt !== 0) throw new X402Error("invalid_batch_settlement_svm_voucher_expiry", "vouchers must not expire (expiresAt 0)");
  let sig: Uint8Array;
  try {
    sig = decodeBase58(w.signature);
  } catch {
    throw new X402Error("invalid_batch_settlement_svm_voucher_signature", "voucher signature is not base58");
  }
  return { channel, cumulative: w.maxClaimableAmount, expiresAt: "0", signer, signature: bytesToHex(sig) };
}

/** Phase 1 checks for a `deposit` that opens a channel (top-ups are not offered yet). */
export function verifyBatchOpen(p: PaymentPayload, t: BatchTerms, amount: bigint, currentSlot: bigint): { cc: BatchChannelConfig; channel: string; open: DecodedOpen; deposit: bigint; voucher: ChannelVoucher } {
  const { cc, channel } = checkBatchConfig(p, t, amount);
  const dep = p.payload.deposit as { amount?: string; transaction?: string } | undefined;
  if (!dep || typeof dep.amount !== "string" || !/^\d+$/.test(dep.amount) || typeof dep.transaction !== "string") throw new X402Error("invalid_batch_settlement_svm_payload", "deposit is missing or incomplete");
  const deposit = BigInt(dep.amount);
  let open: DecodedOpen;
  try {
    open = decodeOpenTx(dep.transaction, { feePayer: t.feePayer, programId: t.programId });
  } catch (e) {
    if (e instanceof OpenTxError) throw new X402Error("invalid_batch_settlement_svm_deposit_transaction", `${e.code}: ${e.message}`);
    throw e;
  }
  const checks: [boolean, string][] = [
    [open.channel === channel, "the open's channel is not the PDA of channelConfig"],
    [open.payer === cc.payer && open.payee === t.feePayer && open.rentPayer === t.feePayer, "payer, payee or rent payer is not as configured"],
    [open.mint === t.asset && open.authorizedSigner === cc.payerAuthorizer, "mint or authorized signer is not as configured"],
    [open.salt === BigInt(cc.salt) && open.openSlot === BigInt(cc.openSlot) && open.gracePeriod === t.withdrawDelay, "salt, open slot or grace is not as configured"],
    [open.deposit === deposit, "deposit.amount does not match the transaction"],
    [deposit >= amount, "the deposit does not cover one request"],
    [open.splits.length === 1 && open.splits[0]!.recipient === t.payTo && open.splits[0]!.bps === 10_000, "the distribution is not 100% to payTo"],
    [open.openSlot <= currentSlot && currentSlot - open.openSlot <= OPEN_SLOT_WINDOW, "openSlot is outside the window of the current slot"],
  ];
  for (const [ok, why] of checks) if (!ok) throw new X402Error("invalid_batch_settlement_svm_deposit_transaction", why);
  const voucher = batchVoucher(p.payload.voucher, channel, cc.payerAuthorizer);
  if (BigInt(voucher.cumulative) !== amount) throw new X402Error("invalid_batch_settlement_svm_cumulative_amount_mismatch", `a new channel's first voucher must be ${amount}`);
  return { cc, channel, open, deposit, voucher };
}

export function batchResponse(f: { success: boolean; payer: string; transaction: string; network: string; amount: string; charged: bigint; channel: string; deposit: bigint; settled: bigint; cumulative: bigint; errorReason?: string }): string {
  return encodeHeader({
    success: f.success,
    ...(f.errorReason ? { errorReason: f.errorReason } : {}),
    payer: f.payer,
    transaction: f.transaction,
    network: f.network,
    amount: f.amount,
    extra: {
      commitmentId: `${f.channel}:${f.cumulative}`,
      chargedAmount: f.charged.toString(),
      channelState: { channelId: f.channel, balance: f.deposit.toString(), totalClaimed: f.settled.toString(), withdrawRequestedAt: 0, chargedCumulativeAmount: f.cumulative.toString() },
    },
  });
}
