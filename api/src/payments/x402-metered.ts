/**
 * The two x402 v2 schemes on Solana that charge what a request actually cost, not its ceiling:
 *
 *   - `batch-settlement`, server voucher mode (specs/schemes/batch-settlement/scheme_batch_settlement_svm.md): the
 *     channel's voucher signer is CUSP's operator key. Each request carries the payer's signature over a single-use,
 *     expiring authorization of at most the ceiling; CUSP meters the answer and returns the voucher it signed for the
 *     new cumulative, which the payer checks. The hub's operator channel, spoken in x402.
 *   - `upto` (specs/schemes/upto/scheme_upto_svm.md): one channel for one request. The payer deposits the ceiling, CUSP
 *     serves, then closes with the actual cost, and the rest goes back in the same transaction.
 *
 * The channel shape is the hub's leg 1 in both: payee and rent payer = the lifecycle key, 10000 bps to the vault.
 */
import { decodeBase58, encodeBase58 } from "@cusp/sdk/base58";
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils";

import { OPEN_SLOT_WINDOW } from "./channels";
import { isAddress, TOKEN_PROGRAM } from "./solana";
import type { ChannelVoucher } from "./types";
import { decodeOpenTx, OpenTxError, type DecodedOpen } from "./wire";
import { X402Error, type BatchTerms, type BatchVoucherWire, type PaymentPayload } from "./x402";

const te = new TextEncoder();
const AUTHORIZATION_DOMAIN = te.encode("x402-batch-authorization-v2");
/** How far a payer's clock may run ahead of CUSP's. */
export const CLOCK_SKEW_SECS = 60;
const DECIMAL = /^(0|[1-9]\d{0,19})$/;
const U64_MAX = (1n << 64n) - 1n;

export interface BatchAuthorization {
  type: "proof";
  channelId: string;
  payer: string;
  requestId: string;
  authorizedAmount: string;
  /** Unix seconds. */
  expiresAt: number;
  /** Base58 ed25519 by the payer over `authorizationPayload`. */
  signature: string;
}

/** The bytes the payer signs: domain, channel, payer, operator, u16 length and request id, amount (u64), expiry (i64). */
export function authorizationPayload(a: { channelId: string; payer: string; operator: string; requestId: string; authorizedAmount: bigint; expiresAt: number }): Uint8Array {
  const id = te.encode(a.requestId);
  if (id.length < 1 || id.length > 256) throw new RangeError("requestId must be 1 to 256 bytes");
  const len = new Uint8Array(2);
  new DataView(len.buffer).setUint16(0, id.length, true);
  const tail = new Uint8Array(16);
  const v = new DataView(tail.buffer);
  v.setBigUint64(0, a.authorizedAmount, true);
  v.setBigInt64(8, BigInt(a.expiresAt), true);
  return concatBytes(AUTHORIZATION_DOMAIN, decodeBase58(a.channelId), decodeBase58(a.payer), decodeBase58(a.operator), len, id, tail);
}

/**
 * Check a payer's authorization for one request: `authorizedAmount` must be exactly `amount`, and it must expire within
 * the scheme's window. Returns the single-use key to spend before serving (see `authorizationNonceTtl`).
 */
export function verifyAuthorization(raw: unknown, want: { channel: string; payer: string; operator: string; amount: string; maxTimeoutSeconds: number }, nowSecs: number): { nonce: string } {
  const a = raw as Partial<BatchAuthorization> | undefined;
  const bad = (why: string) => new X402Error("invalid_batch_settlement_svm_payload_type", why);
  if (!a || typeof a !== "object") throw bad("this channel is paid with an authorization, and the payload has none");
  if (a.type !== "proof" || typeof a.requestId !== "string" || typeof a.signature !== "string" || typeof a.authorizedAmount !== "string" || !DECIMAL.test(a.authorizedAmount) || !Number.isSafeInteger(a.expiresAt)) throw bad("the authorization is incomplete");
  if (a.channelId !== want.channel) throw new X402Error("invalid_batch_settlement_svm_channel_id_mismatch", "the authorization is for another channel");
  if (a.payer !== want.payer) throw new X402Error("invalid_batch_settlement_svm_voucher_signature", "the authorization is not from the channel's payer");
  if (a.authorizedAmount !== want.amount) throw bad(`the authorization is for ${a.authorizedAmount}, the accepted amount is ${want.amount}`);
  if (nowSecs >= a.expiresAt!) throw bad("the authorization has expired");
  if (a.expiresAt! > nowSecs + want.maxTimeoutSeconds + CLOCK_SKEW_SECS) throw bad(`the authorization must expire within ${want.maxTimeoutSeconds} seconds`);
  const id = te.encode(a.requestId);
  if (id.length < 1 || id.length > 256) throw bad("requestId must be 1 to 256 bytes");
  let ok = false;
  try {
    const amount = BigInt(a.authorizedAmount);
    ok = amount <= U64_MAX && ed25519.verify(decodeBase58(a.signature), authorizationPayload({ channelId: want.channel, payer: want.payer, operator: want.operator, requestId: a.requestId, authorizedAmount: amount, expiresAt: a.expiresAt! }), decodeBase58(want.payer));
  } catch {
    ok = false;
  }
  if (!ok) throw new X402Error("invalid_batch_settlement_svm_voucher_signature", "the authorization's signature is not the payer's");
  return { nonce: bytesToHex(sha256(id)) };
}

/** How long a spent authorization is remembered: past the latest expiry `verifyAuthorization` accepts. */
export const authorizationNonceTtl = (t: { maxTimeoutSeconds: number }) => t.maxTimeoutSeconds + 2 * CLOCK_SKEW_SECS;

/** A ledger voucher (hex signature) as x402 carries it (base58). */
export function wireVoucher(v: ChannelVoucher): BatchVoucherWire {
  return { channelId: v.channel, maxClaimableAmount: v.cumulative, expiresAt: Number(v.expiresAt), signature: encodeBase58(hexToBytes(v.signature)) };
}

// ---------------------------------------------------------------- upto

export type UptoTerms = Omit<BatchTerms, "minDeposit" | "operator">;

export function uptoRequirements(t: UptoTerms, amount: bigint, hints?: { blockhash: string; lastValidBlockHeight: number; slot: number }) {
  return {
    scheme: "upto" as const,
    network: t.network,
    amount: amount.toString(),
    asset: t.asset,
    payTo: t.payTo,
    maxTimeoutSeconds: t.maxTimeoutSeconds,
    extra: {
      paymentFlow: "escrow",
      feePayer: t.feePayer,
      receiverAuthorizer: t.receiverAuthorizer,
      withdrawDelay: t.withdrawDelay,
      tokenProgram: TOKEN_PROGRAM,
      ...(hints ? { recentBlockhash: hints.blockhash, lastValidBlockHeight: String(hints.lastValidBlockHeight), recentSlot: hints.slot } : {}),
      transactionVersions: [0],
    },
  };
}

/** The static checks of an `upto` authorization, before CUSP signs its `open` as fee payer. */
export function verifyUpto(p: PaymentPayload, t: UptoTerms, amount: bigint, currentSlot: bigint, nowSecs: number): { channel: string; payer: string; open: DecodedOpen } {
  const a = p.accepted;
  const ex = (a.extra ?? {}) as Record<string, unknown>;
  if (a.scheme !== "upto") throw new X402Error("unsupported_scheme", `scheme ${a.scheme} is not upto`);
  if (a.network !== t.network || a.asset !== t.asset || a.payTo !== t.payTo || ex.feePayer !== t.feePayer || ex.receiverAuthorizer !== t.receiverAuthorizer || ex.withdrawDelay !== t.withdrawDelay) {
    throw new X402Error("invalid_payload", "the accepted requirements are not the ones CUSP offers");
  }
  if (a.amount !== amount.toString()) throw new X402Error("invalid_payload", `amount ${a.amount} is not this request's ceiling ${amount}`);
  const w = p.payload;
  if ("voucherSignature" in w) throw new X402Error("invalid_upto_svm_payload_unexpected_voucher", "voucherSignature is the server's to add");
  if ("type" in w) throw new X402Error("invalid_upto_svm_payload_type", "type is the server's to add");
  const int = (v: unknown) => (typeof v === "number" ? (Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null) : typeof v === "string" && DECIMAL.test(v) ? BigInt(v) : null);
  const [nonce, openSlot, expiresAt, validAfter] = [int(w.nonce), int(w.openSlot), int(w.expiresAt), int(w.validAfter ?? 0)];
  if (typeof w.from !== "string" || !isAddress(w.from) || typeof w.openTransaction !== "string" || nonce === null || openSlot === null || expiresAt === null || validAfter === null) throw new X402Error("invalid_payload", "the upto payload is incomplete");
  if (w.maxAmount !== a.amount || w.deposit !== a.amount) throw new X402Error("invalid_payload", `maxAmount and deposit must be exactly ${a.amount}`);
  if (w.authorizedSigner !== t.receiverAuthorizer) throw new X402Error("invalid_upto_svm_authorizer_address_mismatch", "authorizedSigner is not the offered receiverAuthorizer");
  const now = BigInt(nowSecs);
  if (validAfter > now + BigInt(CLOCK_SKEW_SECS) || expiresAt <= now) throw new X402Error("invalid_payload", "the authorization is not valid now");
  if (expiresAt > now + BigInt(t.maxTimeoutSeconds + CLOCK_SKEW_SECS)) throw new X402Error("invalid_upto_svm_payload_channel_lifetime_exceeded", `expiresAt must be within ${t.maxTimeoutSeconds} seconds`);
  let open: DecodedOpen;
  try {
    open = decodeOpenTx(w.openTransaction, { feePayer: t.feePayer, programId: t.programId });
  } catch (e) {
    if (e instanceof OpenTxError) throw new X402Error("invalid_payload", `${e.code}: ${e.message}`);
    throw e;
  }
  const checks: [boolean, string][] = [
    [open.channel === w.channelId, "channelId is not the open's channel"],
    [open.payer === w.from && open.payer !== t.feePayer, "the open's payer is not `from`"],
    [open.payee === t.feePayer && open.rentPayer === t.feePayer, "payee and rent payer must be the fee payer"],
    [open.mint === t.asset && open.authorizedSigner === t.receiverAuthorizer, "mint or authorized signer is not as offered"],
    [open.salt === nonce && open.openSlot === openSlot && open.gracePeriod === t.withdrawDelay, "nonce, openSlot or grace is not as offered"],
    [open.deposit === amount, "the open's deposit is not the ceiling"],
    [open.splits.length === 1 && open.splits[0]!.recipient === t.payTo && open.splits[0]!.bps === 10_000, "the distribution is not 100% to payTo"],
    [open.openSlot <= currentSlot && currentSlot - open.openSlot <= OPEN_SLOT_WINDOW, "openSlot is outside the window of the current slot"],
  ];
  for (const [ok, why] of checks) if (!ok) throw new X402Error("invalid_payload", why);
  return { channel: open.channel, payer: open.payer, open };
}
