/**
 * Provider referrals in the app (api/src/referrals): the invite link, the code people type, and where each referral
 * stands and what it pays in words. Every number comes from the gateway (GET /v1/referrals/program).
 */
import type { ApiReferral, ApiReferralProgram, ApiReferralRewards } from "./api-types";
import { dateTime, microCredits, num, tokens } from "./format";

/** Where an invite code waits between opening the link and signing in with the wallet that registers. */
export const INVITE_STORAGE_KEY = "cusp.invite";

const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** A code as the gateway stores it, or null: case, spaces, dashes and O/I/L typed for 0/1 do not matter. */
export function inviteCode(s: string | null | undefined): string | null {
  if (!s) return null;
  const c = s.trim().toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return CODE_RE.test(c) ? c : null;
}

/** The link a provider shares: the provider console, which records the invite once the new wallet signs in. */
export const inviteUrl = (origin: string, code: string): string => `${origin.replace(/\/+$/, "")}/app/provider?invite=${code}`;

/** The tag on a referral: a StatusTag status (for its colour) and a word. */
export function referralTag(r: Pick<ApiReferral, "state">): { status: string; label: string } {
  switch (r.state) {
    case "counted":
      return { status: "active", label: "counted" };
    case "waiting":
      return { status: "probation", label: "in progress" };
    case "not_registered":
      return { status: "unregistered", label: "not registered" };
    default:
      return { status: "exiting", label: "not counted" };
  }
}

/** Where a referral stands, in one line. */
export function referralProgress(r: Pick<ApiReferral, "state" | "reason" | "progress">): string {
  const p = r.progress;
  if (r.state === "not_counted") return r.reason ?? "Not counted.";
  if (r.state === "counted") return `Finished probation and served ${num(p.needed)} correct requests to real buyers.`;
  if (r.state === "not_registered") return "Accepted the invite; not registered on chain yet.";
  const steps = [p.probation_passed ? "Probation finished" : "On probation", `${num(Math.min(p.correct_requests, p.needed))} of ${num(p.needed)} correct requests to real buyers`];
  return `${steps.join(", ")}${p.recent_fault ? "; held back by a failed check in the last 30 days" : ""}.`;
}

/** 100 basis points as "1%", 50 as "0.5%". */
export const bpsPct = (bps: number): string => `${bps / 100}%`;

/** Micro-USDC with the money named for what it is: "0.02 devnet USDC". */
export const rewardMoney = (micro: string | number | bigint, p: Pick<ApiReferralProgram, "currency">): string => `${microCredits(micro, { unit: false })} ${p.currency}`;

/** Where the referrer's share stands for one invite, in one line. */
export function shareState(r: ApiReferralRewards): string {
  if (r.stopped_at) return r.stop_reason === "same_owner" ? "Stopped: both providers look like one owner." : "Stopped: the verifier flagged this provider.";
  if (!r.started_at) return `Starts at ${tokens(r.threshold)} tokens, after probation.`;
  return r.ends_at && r.ends_at < Date.now() ? `Ended ${dateTime(r.ends_at)}.` : `Paying until ${dateTime(r.ends_at ?? r.started_at)}.`;
}

/** What 100 USDC of an invited provider's earnings does, from the program's own numbers. */
export function per100(p: ApiReferralProgram): { fee: number; share: number; rebate: number; kept: number } {
  return { fee: p.fee_bps / 100, share: p.share_bps / 100, rebate: p.rebate_bps / 100, kept: (p.fee_bps - p.share_bps - p.rebate_bps) / 100 };
}

/** Why the gateway refused an invite, in words for the person who tried. */
export function inviteRefusal(code: string | undefined, fallback: string): string {
  switch (code) {
    case "self_referral":
      return "This is your own invite. Share it with another provider.";
    case "already_invited":
      return "This wallet already accepted an invite.";
    case "mutual_referral":
      return "This provider joined through your invite, so you cannot join through theirs.";
    case "already_active":
      return "This provider finished probation before accepting an invite, so the invite cannot be recorded.";
    case "invite_too_late":
      return "An invite has to be accepted within 14 days of first serving.";
    case "agent_not_yours":
      return "This registry entry belongs to another wallet.";
    case "agent_not_found":
      return "The Solana Agent Registry has no entry at this address on devnet.";
    case "invite_not_found":
      return "No provider has this invite code. Check it and try again.";
    default:
      return fallback;
  }
}
