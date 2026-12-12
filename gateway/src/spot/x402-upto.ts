/**
 * x402 v2 `upto` on SVM (x402-foundation/x402 specs/schemes/upto/scheme_upto_svm.md at 5a74911), self-facilitated:
 * CUSP's K1 payee key is the `feePayer` (fee and rent sponsor, and the zero-share channel payee that signs
 * `settleAndSeal`), CUSP's operator key is the `receiverAuthorizer` (the channel's voucher signer), and `payTo` is
 * CUSP's payout. Each paid request is one channel: open (client-signed, CUSP co-signs) → admit → serve → voucher for
 * the metered amount → `settleAndSeal` + `distribute` in one transaction → `PAYMENT-RESPONSE`.
 *
 * This module builds the requirements and statically verifies a `PAYMENT-SIGNATURE`; the front door does the chain work.
 */
import { PublicKey } from "@cusp/sdk";
import { pcChannelPda, PAYMENT_CHANNELS_PROGRAM_ID, TOKEN_PROGRAM_ID, type SplitEntry } from "@cusp/sdk/payment-channels";

import { decodeOpenTx, OpenTxError, sameSplits, type DecodedOpen } from "./wire";

export const X402_PAYMENT_REQUIRED = "payment-required";
export const X402_PAYMENT_SIGNATURE = "payment-signature";
export const X402_PAYMENT_RESPONSE = "payment-response";

/** CAIP-2 ids the reference clients know. A local validator has no id of its own that they accept; see the e2e. */
export const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const SOLANA_DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

export interface UptoTerms {
  network: string;
  asset: PublicKey;
  payTo: PublicKey;
  feePayer: PublicKey;
  receiverAuthorizer: PublicKey;
  withdrawDelay: number;
  maxTimeoutSeconds: number;
}

export interface UptoRequirements {
  scheme: "upto";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: {
    feePayer: string;
    receiverAuthorizer: string;
    withdrawDelay: number;
    tokenProgram: string;
    recentBlockhash?: string;
    lastValidBlockHeight?: string;
    recentSlot?: number;
    transactionVersions: number[];
  };
}

export function uptoRequirements(t: UptoTerms, amount: bigint, hints: { blockhash: string; lastValidBlockHeight: number; slot: number }): UptoRequirements {
  return {
    scheme: "upto",
    network: t.network,
    amount: amount.toString(),
    asset: t.asset.toBase58(),
    payTo: t.payTo.toBase58(),
    maxTimeoutSeconds: t.maxTimeoutSeconds,
    extra: {
      feePayer: t.feePayer.toBase58(),
      receiverAuthorizer: t.receiverAuthorizer.toBase58(),
      withdrawDelay: t.withdrawDelay,
      tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
      recentBlockhash: hints.blockhash,
      lastValidBlockHeight: String(hints.lastValidBlockHeight),
      recentSlot: hints.slot,
      transactionVersions: [0],
    },
  };
}

export function paymentRequired(url: string, description: string, accepts: UptoRequirements[], error = "PAYMENT-SIGNATURE header is required") {
  return { x402Version: 2, error, resource: { url, description, mimeType: "application/json" }, accepts };
}

export interface VerifiedUpto {
  from: PublicKey;
  channel: PublicKey;
  maxAmount: bigint;
  expiresAt: bigint;
  open: DecodedOpen;
  splits: SplitEntry[];
  accepted: Record<string, unknown>;
}

export class UptoError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const big = (v: unknown, name: string): bigint => {
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  throw new UptoError("invalid_payload", `${name} is not an unsigned integer`);
};

/**
 * Static checks on a `PAYMENT-SIGNATURE` header against the terms CUSP offers for this request, in the order of the
 * spec's deposit-settle procedure (steps 0-7). `expectedAmount` is the ceiling CUSP computed for this exact request
 * body: a client that authorizes more (an overpaying credential) or less is refused, as is one that changes any term.
 */
export function verifyUptoHeader(header: string, terms: UptoTerms, expectedAmount: bigint, nowSecs: number): VerifiedUpto {
  let env: { x402Version?: number; accepted?: Record<string, unknown>; payload?: Record<string, unknown> };
  try {
    env = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    throw new UptoError("invalid_payload", "PAYMENT-SIGNATURE is not base64 JSON");
  }
  if (env.x402Version !== 2) throw new UptoError("invalid_x402_version", "only x402Version 2 is accepted");
  const acc = env.accepted ?? {};
  const p = env.payload ?? {};
  if ("voucherSignature" in p) throw new UptoError("invalid_upto_svm_payload_unexpected_voucher", "voucherSignature is claim-only and server-owned");
  if ("type" in p) throw new UptoError("invalid_upto_svm_payload_type", "type is per-settle, not part of the client authorization");
  const extra = (acc.extra ?? {}) as Record<string, unknown>;
  const mismatch = (cond: boolean, what: string) => {
    if (cond) throw new UptoError("invalid_payment_requirements", `accepted ${what} does not match CUSP's requirements`);
  };
  mismatch(acc.scheme !== "upto", "scheme");
  mismatch(acc.network !== terms.network, "network");
  mismatch(acc.asset !== terms.asset.toBase58(), "asset");
  mismatch(acc.payTo !== terms.payTo.toBase58(), "payTo");
  mismatch(extra.feePayer !== terms.feePayer.toBase58(), "extra.feePayer");
  mismatch(extra.receiverAuthorizer !== terms.receiverAuthorizer.toBase58(), "extra.receiverAuthorizer");
  mismatch(extra.withdrawDelay !== terms.withdrawDelay, "extra.withdrawDelay");

  const maxAmount = big(p.maxAmount, "maxAmount");
  const deposit = big(p.deposit, "deposit");
  const acceptedAmount = big(acc.amount, "accepted.amount");
  if (maxAmount !== expectedAmount || acceptedAmount !== expectedAmount || deposit !== maxAmount) {
    throw new UptoError("invalid_upto_svm_amount_mismatch", `authorization is for ${maxAmount} (deposit ${deposit}); this request's ceiling is ${expectedAmount}`);
  }
  const expiresAt = big(p.expiresAt, "expiresAt");
  const validAfter = p.validAfter === undefined ? 0n : big(p.validAfter, "validAfter");
  if (expiresAt === 0n) throw new UptoError("invalid_payload", "expiresAt must be nonzero");
  if (validAfter > BigInt(nowSecs) || BigInt(nowSecs) >= expiresAt) throw new UptoError("invalid_payload", "authorization is not valid now");
  if (expiresAt > BigInt(nowSecs + terms.maxTimeoutSeconds + 30)) throw new UptoError("invalid_upto_svm_payload_expires_at_mismatch", "expiresAt is later than now + maxTimeoutSeconds");
  if (p.authorizedSigner !== terms.receiverAuthorizer.toBase58()) throw new UptoError("invalid_payload", "authorizedSigner is not the receiverAuthorizer");
  const from = new PublicKey(String(p.from));
  const nonce = big(p.nonce, "nonce");
  const openSlot = big(p.openSlot, "openSlot");
  const [pda] = pcChannelPda({ payer: from, payee: terms.feePayer, mint: terms.asset, authorizedSigner: terms.receiverAuthorizer, salt: nonce, openSlot }, PAYMENT_CHANNELS_PROGRAM_ID);
  if (p.channelId !== pda.toBase58()) throw new UptoError("invalid_payload", "channelId is not the PDA of the authorization's terms");

  let open: DecodedOpen;
  try {
    open = decodeOpenTx(String(p.openTransaction ?? ""), { feePayer: terms.feePayer });
  } catch (e) {
    if (e instanceof OpenTxError) throw new UptoError(`invalid_open_transaction:${e.code}`, e.message);
    throw e;
  }
  if (open.version !== 0) throw new UptoError("unsupported_transaction_version", "only version-0 messages are accepted (extra.transactionVersions = [0])");
  const splits = [{ recipient: terms.payTo, bps: 10_000 }];
  const checks: [boolean, string][] = [
    [open.payer.equals(from), "payer is not payload.from"],
    [open.payee.equals(terms.feePayer), "payee is not extra.feePayer"],
    [open.mint.equals(terms.asset), "mint is not the asset"],
    [open.authorizedSigner.equals(terms.receiverAuthorizer), "authorized signer is not extra.receiverAuthorizer"],
    [open.channel.equals(pda), "channel is not payload.channelId"],
    [open.salt === nonce, "salt is not payload.nonce"],
    [open.deposit === maxAmount, "deposit is not payload.maxAmount"],
    [open.gracePeriod === terms.withdrawDelay, "grace period is not extra.withdrawDelay"],
    [open.openSlot === openSlot, "open slot is not payload.openSlot"],
    [sameSplits(open.splits, splits), "distribution is not 100% to payTo"],
    [open.memos.length >= 1, "a Memo instruction is required"],
  ];
  for (const [ok, why] of checks) if (!ok) throw new UptoError("invalid_open_transaction", why);
  return { from, channel: pda, maxAmount, expiresAt, open, splits, accepted: acc };
}
