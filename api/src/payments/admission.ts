/**
 * Leg-1 channel admission, ported from `gateway/src/spot/admission.ts` to run in a Worker (no web3.js).
 *
 * The Foundation program lets the payer pick the payee, the splits, the grace, the voucher signer and the mint. So
 * a channel that merely exists proves nothing: a buyer can route the payout back to itself with splits, or open with
 * a 1 s grace and take the deposit back with `request_close` → `seal` → `withdraw_payer` before CUSP settles. The
 * gateway meters nothing on a channel until this check passes against the account as it is on chain.
 *
 * The hub's leg-1 shape (docs/spec.md section 7): payee = CUSP lifecycle key with 0% share, splits exactly
 * `[{ settlement vault, 10000 }]` (the x402 batch-settlement shape), signer = the buyer's session key or CUSP's
 * operator key, grace long enough that the settler always answers `request_close` before anyone can `seal`.
 */
import { channelAddress, PAYMENT_CHANNELS_PROGRAM, splitsHash, type PcChannel, type SplitEntry } from "./channels";

export type RefusalReason =
  | "wrong_program"
  | "wrong_address"
  | "not_open"
  | "wrong_payee"
  | "splits_unverified"
  | "split_recipient_not_allowed"
  | "payout_share_too_low"
  | "grace_too_short"
  | "wrong_mint"
  | "unexpected_signer"
  | "deposit_too_small"
  | "deposit_over_cap";

export interface AdmissionPolicy {
  /** CUSP's lifecycle key: the only acceptable payee. */
  payee: string;
  /** Where leg-1 money lands. A split to it counts as CUSP's payout. */
  vault: string;
  mint: string;
  /** Other accepted mints (1:1 USD stablecoins, same decimals); `mint` is always accepted. */
  mints?: string[];
  /** The settler's ceiling for answering `request_close` plus a margin, in seconds. The grace must be at least this. */
  minGraceSecs: number;
  /** Smallest share of every settled amount, in bps, that must reach the vault or the payee. Default 10000. */
  minPayoutShareBps?: number;
  /** Other split recipients tolerated (e.g. a facilitator fee account). */
  allowedSplitRecipients?: string[];
  minDeposit?: bigint;
  /** Largest deposit accepted (operator mode: CUSP's key can sign all of it). */
  maxDeposit?: bigint;
  /** When set, the channel's voucher signer must be this key (operator mode: the operator key). */
  expectedSigner?: string;
  programId?: string;
}

export interface Admission {
  ok: boolean;
  reasons: RefusalReason[];
  /** Human-readable detail per reason, for logs and the buyer's error body. */
  detail: string[];
}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Check a decoded channel against the policy. `owner` is the account's owning program as RPC returned it (a
 * look-alike account owned by another program decodes just as well). `address` is the account's address: it must
 * be the PDA of the channel's own seeds. `splits` is the preimage the buyer declared at open; the account stores
 * only its hash, so a channel with splits is refused unless the preimage is supplied and matches.
 */
export function admitChannel(ch: PcChannel, ctx: { owner: string; address: string; splits?: SplitEntry[] }, policy: AdmissionPolicy): Admission {
  const reasons: RefusalReason[] = [];
  const detail: string[] = [];
  const refuse = (r: RefusalReason, d: string) => {
    reasons.push(r);
    detail.push(d);
  };
  const programId = policy.programId ?? PAYMENT_CHANNELS_PROGRAM;

  if (ctx.owner !== programId) refuse("wrong_program", `owned by ${ctx.owner}, not the Foundation payment-channels program`);
  const [pda] = channelAddress({ payer: ch.payer, payee: ch.payee, mint: ch.mint, authorizedSigner: ch.authorizedSigner, salt: ch.salt, openSlot: ch.openSlot }, programId);
  if (pda !== ctx.address) refuse("wrong_address", `the account at ${ctx.address} is not the PDA of its own seeds (${pda})`);
  if (ch.status !== "open") refuse("not_open", `status ${ch.status}; only open channels are metered`);
  if (ch.payee !== policy.payee) refuse("wrong_payee", `payee ${ch.payee} is not CUSP's ${policy.payee}`);
  if (ch.gracePeriod < policy.minGraceSecs) refuse("grace_too_short", `grace ${ch.gracePeriod}s is under ${policy.minGraceSecs}s: the payer could seal and withdraw before CUSP settles`);
  const accepted = [policy.mint, ...(policy.mints ?? [])];
  if (!accepted.includes(ch.mint)) refuse("wrong_mint", `mint ${ch.mint} is not one of ${accepted.join(", ")}`);
  if (policy.expectedSigner && ch.authorizedSigner !== policy.expectedSigner) refuse("unexpected_signer", `voucher signer ${ch.authorizedSigner} is not ${policy.expectedSigner}`);
  if (policy.minDeposit !== undefined && ch.deposit < policy.minDeposit) refuse("deposit_too_small", `deposit ${ch.deposit} is under ${policy.minDeposit}`);
  if (policy.maxDeposit !== undefined && ch.deposit > policy.maxDeposit) refuse("deposit_over_cap", `deposit ${ch.deposit} is over ${policy.maxDeposit}`);

  // Who gets paid: the payee's implicit remainder plus every split, each either CUSP's or allow-listed.
  const emptyHash = splitsHash([]);
  let entries: SplitEntry[] | null;
  if (eq(ch.distributionHash, emptyHash)) entries = [];
  else if (!ctx.splits) entries = null;
  else if (!eq(splitsHash(ctx.splits), ch.distributionHash)) entries = null;
  else entries = ctx.splits;
  if (!entries) refuse("splits_unverified", "the channel commits to splits whose preimage was not supplied or does not match");
  else {
    const ours = new Set([policy.vault, policy.payee]);
    const allowed = new Set(policy.allowedSplitRecipients ?? []);
    const explicit = entries.reduce((n, e) => n + e.bps, 0);
    let share = Math.max(0, 10_000 - explicit); // payee remainder, and the payee is checked to be CUSP's above
    const foreign: string[] = [];
    for (const e of entries) {
      if (ours.has(e.recipient)) share += e.bps;
      else if (!allowed.has(e.recipient)) foreign.push(e.recipient);
    }
    if (foreign.length) refuse("split_recipient_not_allowed", `split recipients ${foreign.join(", ")} are neither CUSP's nor allow-listed`);
    const min = policy.minPayoutShareBps ?? 10_000;
    if (share < min) refuse("payout_share_too_low", `CUSP's payout share is ${share} bps, under ${min}`);
  }
  return { ok: reasons.length === 0, reasons, detail };
}

/** The hub's leg-1 split: everything to the settlement vault. */
export function leg1Splits(vault: string): SplitEntry[] {
  return [{ recipient: vault, bps: 10_000 }];
}
