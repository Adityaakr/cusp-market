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
 * policy input here, not a constant. So is how strict admission is: `strict` (empty splits, 24 h grace) refuses the
 * channels standard x402/MPP clients open; `standard` accepts them within bounds that keep every loss case refused
 * (docs/solana-ai.md, "Admission modes").
 */
import { PublicKey } from "@cusp/sdk";
import { EMPTY_SPLITS_HASH, PAYMENT_CHANNELS_PROGRAM_ID, PcChannelStatus, splitsHash, type PcChannel, type SplitEntry } from "@cusp/sdk/payment-channels";

export type RefusalReason =
  | "wrong_program"
  | "not_open"
  | "wrong_payee"
  | "splits_not_empty"
  | "splits_unverified"
  | "split_recipient_not_allowed"
  | "payee_share_too_low"
  | "grace_too_short"
  | "wrong_mint"
  | "unexpected_signer"
  | "deposit_too_small";

/**
 * K1 decision switch. `strict` is today's rule: the payee is CUSP's, splits are empty and the grace is long (24 h).
 * `standard` accepts the channels standard x402 `upto` and MPP `session` clients open: a short grace (the MPP
 * recommendation is 15 min) as long as it stays above the settler's settle ceiling, and splits as long as every
 * recipient is allow-listed and CUSP's payout share stays above a floor. Which one CUSP runs is part of the open K1
 * decision, so it is configuration (`CUSP_SPOT_ADMISSION`), not code.
 */
export type AdmissionMode = "strict" | "standard";

export interface StandardModePolicy {
  /**
   * The settler's settle ceiling in seconds: the longest a voucher may sit unsettled, and the longest the settler
   * may take to answer a `requestClose`. The grace must be at least this plus `graceMarginSecs`, so the settler always
   * gets to `settleAndSeal` before anyone can `seal`. `assertSettlerFitsPolicy` refuses to start a settler that is slower.
   */
  settleCeilingSecs: number;
  /** Extra seconds on top of the ceiling: RPC slowness, a missed tick. */
  graceMarginSecs: number;
  /**
   * Who counts as CUSP's payout. In an x402 `upto` channel the payee seat holds a zero share and 100% is split to
   * `payTo`; in an MPP channel the payee takes the implicit remainder. Defaults to `acceptablePayees`.
   */
  payoutRecipients?(ch: PcChannel): PublicKey[];
  /** Split recipients allowed besides the payout recipients, e.g. a facilitator's fee account. */
  allowedSplitRecipients: PublicKey[];
  /** Smallest share of every settled amount, in basis points, that must reach CUSP's payout recipients. */
  minPayoutShareBps: number;
}

export interface AdmissionPolicy {
  /**
   * K1 seam: the payee a spot channel must name. Under K1 (a) this is CUSP's payee key, under (b) the clearing PDA,
   * under (c) the provider the request is routed to. Return every acceptable payee.
   */
  acceptablePayees(ch: PcChannel): PublicKey[];
  /** The settlement mint (USDC). */
  mint: PublicKey;
  /**
   * Shortest grace accepted in `strict` mode, in seconds. ARC 3.4: at least 24 h plus the longest pause CUSP's
   * settler could suffer, so a `requestClose` can always be answered with `settleAndSeal` before anyone can `seal`.
   * `standard` mode derives its floor from the settler's ceiling instead (`StandardModePolicy`).
   */
  minGraceSecs: number;
  /** The voucher signer CUSP registered for the account (a session key or a managed signer), if it pins one. */
  expectedSigner?(ch: PcChannel): PublicKey | null;
  /** Smallest deposit worth metering against, in base units. */
  minDeposit?: bigint;
  /** The K1 switch; `strict` when absent. */
  mode?: AdmissionMode;
  /** Required when `mode` is `standard`. */
  standard?: StandardModePolicy;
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
 * pass it, because a look-alike account owned by another program decodes just as well. `splits` is the preimage the
 * client declared (from its open transaction); the account stores only its hash, so `standard` mode refuses a
 * channel with splits unless the preimage is supplied and hashes to the committed value.
 */
export function admitChannel(ch: PcChannel, owner: PublicKey, policy: AdmissionPolicy, splits?: SplitEntry[]): Admission {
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
  const mode = policy.mode ?? "strict";
  if (mode === "strict") {
    if (!eqBytes(ch.distributionHash, EMPTY_SPLITS_HASH)) refuse("splits_not_empty", "the channel commits to a splits preimage, so part of every settled amount can be paid to someone other than the payee");
    if (ch.gracePeriod < policy.minGraceSecs) refuse("grace_too_short", `grace ${ch.gracePeriod}s is under ${policy.minGraceSecs}s: the payer could seal and withdraw before CUSP settles`);
  } else {
    const std = policy.standard;
    if (!std) throw new Error("admission mode 'standard' needs policy.standard");
    const minGrace = std.settleCeilingSecs + std.graceMarginSecs;
    if (ch.gracePeriod < minGrace) {
      refuse("grace_too_short", `grace ${ch.gracePeriod}s is under the settler's ${std.settleCeilingSecs}s settle ceiling plus ${std.graceMarginSecs}s margin: the payer could seal and withdraw before CUSP settles`);
    }
    const payout = std.payoutRecipients?.(ch) ?? payees;
    const share = payoutShare(ch, splits, payees, payout, std.allowedSplitRecipients);
    if (share.kind === "unverified") refuse("splits_unverified", share.detail);
    else {
      if (share.foreign.length) refuse("split_recipient_not_allowed", `split recipients ${share.foreign.join(", ")} are neither CUSP's payout nor allow-listed`);
      if (share.bps < std.minPayoutShareBps) refuse("payee_share_too_low", `CUSP's payout share is ${share.bps} bps, under the ${std.minPayoutShareBps} bps floor`);
    }
  }
  if (!ch.mint.equals(policy.mint)) refuse("wrong_mint", `mint ${ch.mint.toBase58()} is not ${policy.mint.toBase58()}`);
  const signer = policy.expectedSigner?.(ch) ?? null;
  if (signer && !signer.equals(ch.authorizedSigner)) refuse("unexpected_signer", `voucher signer ${ch.authorizedSigner.toBase58()} is not the registered ${signer.toBase58()}`);
  if (policy.minDeposit !== undefined && ch.deposit < policy.minDeposit) refuse("deposit_too_small", `deposit ${ch.deposit} is under ${policy.minDeposit}`);

  return { ok: reasons.length === 0, reasons, detail };
}

type Share = { kind: "verified"; bps: number; foreign: string[] } | { kind: "unverified"; detail: string };

/**
 * The share of every settled amount that reaches CUSP: the payee's implicit remainder when the payee is CUSP's, plus
 * every split entry paid to a payout recipient. Also lists split recipients that are neither payout nor allow-listed.
 */
function payoutShare(ch: PcChannel, splits: SplitEntry[] | undefined, payees: PublicKey[], payout: PublicKey[], allowed: PublicKey[]): Share {
  const has = (set: PublicKey[], k: PublicKey) => set.some((p) => p.equals(k));
  let entries: SplitEntry[];
  if (eqBytes(ch.distributionHash, EMPTY_SPLITS_HASH)) entries = [];
  else if (!splits) return { kind: "unverified", detail: "the channel commits to splits but no preimage was supplied, so who is paid cannot be checked" };
  else if (!eqBytes(splitsHash(splits), ch.distributionHash)) return { kind: "unverified", detail: "the supplied splits preimage does not hash to the channel's distribution hash" };
  else entries = splits;
  const explicit = entries.reduce((n, e) => n + e.bps, 0);
  const remainder = Math.max(0, 10_000 - explicit);
  let bps = has(payees, ch.payee) && has(payout, ch.payee) ? remainder : 0;
  const foreign: string[] = [];
  for (const e of entries) {
    if (has(payout, e.recipient)) bps += e.bps;
    else if (!has(allowed, e.recipient)) foreign.push(e.recipient.toBase58());
  }
  if (!has(payout, ch.payee) && remainder > 0) foreign.push(`${ch.payee.toBase58()} (payee remainder ${remainder} bps)`);
  return { kind: "verified", bps, foreign };
}

/**
 * Refuse to run a settler slower than the admission policy assumes. In `standard` mode the grace is only safe when
 * the settler settles every voucher, and answers every `requestClose`, within the configured ceiling.
 */
export function assertSettlerFitsPolicy(policy: AdmissionPolicy, settler: { maxUnsettledAgeMs: number; tickMs: number }): void {
  if ((policy.mode ?? "strict") !== "standard") return;
  const ceilingMs = (policy.standard?.settleCeilingSecs ?? 0) * 1000;
  if (settler.maxUnsettledAgeMs > ceilingMs) throw new Error(`settler maxUnsettledAgeMs ${settler.maxUnsettledAgeMs} exceeds the admission ceiling ${ceilingMs} ms`);
  if (settler.tickMs > ceilingMs) throw new Error(`settler tick ${settler.tickMs} ms exceeds the admission ceiling ${ceilingMs} ms`);
}

export interface AdmissionConfig {
  mode: AdmissionMode;
  settleCeilingSecs: number;
  graceMarginSecs: number;
  minPayoutShareBps: number;
  allowedSplitRecipients: PublicKey[];
}

/**
 * The K1 switch as configuration. `CUSP_SPOT_ADMISSION` is `strict` (default) or `standard`;
 * `CUSP_SPOT_SETTLE_CEILING_SECS` (600), `CUSP_SPOT_GRACE_MARGIN_SECS` (120), `CUSP_SPOT_MIN_PAYOUT_BPS` (9500) and
 * `CUSP_SPOT_ALLOWED_SPLITS` (comma-separated base58) tune `standard`. With the defaults a 15-minute (900 s) grace
 * passes: 600 + 120 = 720 s.
 */
export function admissionConfigFromEnv(env: Record<string, string | undefined> = process.env): AdmissionConfig {
  const mode = (env.CUSP_SPOT_ADMISSION ?? "strict") as AdmissionMode;
  if (mode !== "strict" && mode !== "standard") throw new Error(`CUSP_SPOT_ADMISSION must be strict or standard (the K1 decision), not ${mode}`);
  const num = (k: string, d: number) => {
    const v = env[k] === undefined ? d : Number(env[k]);
    if (!Number.isInteger(v) || v < 0) throw new Error(`${k} must be a non-negative integer`);
    return v;
  };
  const minPayoutShareBps = num("CUSP_SPOT_MIN_PAYOUT_BPS", 9_500);
  if (minPayoutShareBps > 10_000) throw new Error("CUSP_SPOT_MIN_PAYOUT_BPS must be at most 10000");
  return {
    mode,
    settleCeilingSecs: num("CUSP_SPOT_SETTLE_CEILING_SECS", 600),
    graceMarginSecs: num("CUSP_SPOT_GRACE_MARGIN_SECS", 120),
    minPayoutShareBps,
    allowedSplitRecipients: (env.CUSP_SPOT_ALLOWED_SPLITS ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => new PublicKey(s)),
  };
}

/** Apply an `AdmissionConfig` to a base policy (payees, mint, signer). */
export function withAdmissionConfig(base: AdmissionPolicy, cfg: AdmissionConfig, payoutRecipients?: (ch: PcChannel) => PublicKey[]): AdmissionPolicy {
  if (cfg.mode === "strict") return { ...base, mode: "strict", standard: undefined };
  return {
    ...base,
    mode: "standard",
    standard: { settleCeilingSecs: cfg.settleCeilingSecs, graceMarginSecs: cfg.graceMarginSecs, allowedSplitRecipients: cfg.allowedSplitRecipients, minPayoutShareBps: cfg.minPayoutShareBps, payoutRecipients },
  };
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
