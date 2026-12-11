/**
 * Spot-lane admission for Solana Foundation payment channels.
 *
 * The Foundation program lets the payer choose the payee, the splits, the grace period, the voucher signer and the
 * mint freely (docs/003-program-instructions.md, `open`). So a channel that merely exists proves nothing: a buyer can
 * route the payee's share back to itself with splits, or open with a 1 s grace and take the deposit back with
 * `requestClose` → `seal` → `withdrawPayer` before CUSP settles. The gateway therefore meters nothing on a channel
 * until this check passes against the account as it is on chain (ARC 3.4; synthesis K1).
 *
 * Who the payee must be is the open K1 decision (CUSP payee key, clearing PDA, or the routed provider), so it is a
 * policy input here, not a constant.
 */
import { PublicKey } from "@cusp/sdk";
import { EMPTY_SPLITS_HASH, PAYMENT_CHANNELS_PROGRAM_ID, PcChannelStatus, type PcChannel } from "@cusp/sdk/payment-channels";

export type RefusalReason =
  | "wrong_program"
  | "not_open"
  | "wrong_payee"
  | "splits_not_empty"
  | "grace_too_short"
  | "wrong_mint"
  | "unexpected_signer"
  | "deposit_too_small";

export interface AdmissionPolicy {
  /**
   * K1 seam: the payee a spot channel must name. Under K1 (a) this is CUSP's payee key, under (b) the clearing PDA,
   * under (c) the provider the request is routed to. Return every acceptable payee.
   */
  acceptablePayees(ch: PcChannel): PublicKey[];
  /** The settlement mint (USDC). */
  mint: PublicKey;
  /**
   * Shortest grace accepted, in seconds. ARC 3.4: at least 24 h plus the longest pause CUSP's settler could suffer,
   * so a `requestClose` can always be answered with `settleAndSeal` before anyone can `seal`.
   */
  minGraceSecs: number;
  /** The voucher signer CUSP registered for the account (a session key or a managed signer), if it pins one. */
  expectedSigner?(ch: PcChannel): PublicKey | null;
  /** Smallest deposit worth metering against, in base units. */
  minDeposit?: bigint;
}

export const DAY_SECS = 86_400;

export interface Admission {
  ok: boolean;
  reasons: RefusalReason[];
  /** Human-readable detail per reason, for logs and the buyer's error body. */
  detail: string[];
}

const eqBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Check a decoded channel account against the policy. `owner` is the account's owning program as returned by RPC;
 * pass it, because a look-alike account owned by another program decodes just as well.
 */
export function admitChannel(ch: PcChannel, owner: PublicKey, policy: AdmissionPolicy): Admission {
  const reasons: RefusalReason[] = [];
  const detail: string[] = [];
  const refuse = (r: RefusalReason, d: string) => {
    reasons.push(r);
    detail.push(d);
  };

  if (!owner.equals(PAYMENT_CHANNELS_PROGRAM_ID)) refuse("wrong_program", `owned by ${owner.toBase58()}, not the Foundation payment-channels program`);
  if (ch.status !== PcChannelStatus.Open) refuse("not_open", `status ${PcChannelStatus[ch.status] ?? ch.status}; only OPEN channels are metered`);
  const payees = policy.acceptablePayees(ch);
  if (!payees.some((p) => p.equals(ch.payee))) refuse("wrong_payee", `payee ${ch.payee.toBase58()} is not ${payees.map((p) => p.toBase58()).join(" or ")}`);
  if (!eqBytes(ch.distributionHash, EMPTY_SPLITS_HASH)) refuse("splits_not_empty", "the channel commits to a splits preimage, so part of every settled amount can be paid to someone other than the payee");
  if (ch.gracePeriod < policy.minGraceSecs) refuse("grace_too_short", `grace ${ch.gracePeriod}s is under ${policy.minGraceSecs}s: the payer could seal and withdraw before CUSP settles`);
  if (!ch.mint.equals(policy.mint)) refuse("wrong_mint", `mint ${ch.mint.toBase58()} is not ${policy.mint.toBase58()}`);
  const signer = policy.expectedSigner?.(ch) ?? null;
  if (signer && !signer.equals(ch.authorizedSigner)) refuse("unexpected_signer", `voucher signer ${ch.authorizedSigner.toBase58()} is not the registered ${signer.toBase58()}`);
  if (policy.minDeposit !== undefined && ch.deposit < policy.minDeposit) refuse("deposit_too_small", `deposit ${ch.deposit} is under ${policy.minDeposit}`);

  return { ok: reasons.length === 0, reasons, detail };
}

/**
 * What a buyer may spend before the next on-chain settle: the amount already settled on chain plus a credit line,
 * capped by the deposit. Never the raw deposit: a voucher is only money once it settles, and the payer can still
 * `requestClose` (ARC 3.4, "Credit").
 */
export function spendable(ch: Pick<PcChannel, "settled" | "deposit">, creditLine: bigint): bigint {
  const cap = ch.settled + creditLine;
  return cap < ch.deposit ? cap : ch.deposit;
}
