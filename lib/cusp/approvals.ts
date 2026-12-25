/**
 * The approval queue on /app/agents (docs/agent-wallets.md, "Approvals"): waiting requests grouped by agent, the
 * ask-above amount that would cover one, the allowance form, and an approval's outcome in words for the spend log.
 */
import type { ApiApproval } from "./api-types";
import { credits } from "./format";
import { toMicro } from "./key-rules";

/** Micro-USDC to the last digit: approvals are for amounts that would round away. */
export const exactUsdc = (micro: string, opts?: { unit?: boolean }) => credits(Number(micro) / 1e6, opts);

export interface ApprovalGroup {
  /** The agent's key prefix. */
  prefix: string;
  name: string;
  rows: ApiApproval[];
  /** The most all of them can cost, micro-USDC. */
  totalMicro: string;
}

export const totalOf = (rows: { needed_micro: string }[]) => rows.reduce((n, a) => n + BigInt(a.needed_micro), 0n).toString();

/** The requests still waiting at `now`, by agent, the agent whose oldest request runs out first on top. */
export function groupApprovals(rows: ApiApproval[], now: number): ApprovalGroup[] {
  const by = new Map<string, ApiApproval[]>();
  for (const a of rows) if (a.status === "pending" && a.expires_at > now) by.set(a.key_prefix ?? "", [...(by.get(a.key_prefix ?? "") ?? []), a]);
  return [...by]
    .map(([prefix, list]) => ({ prefix, name: list[0]!.key_name ?? (prefix || "agent"), rows: list.sort((a, b) => a.expires_at - b.expires_at), totalMicro: totalOf(list) }))
    .sort((a, b) => a.rows[0]!.expires_at - b.rows[0]!.expires_at);
}

export const requestsText = (rows: { needed_micro: string }[]) => `${rows.length} ${rows.length === 1 ? "request" : "requests"}, up to ${exactUsdc(totalOf(rows))}${rows.length === 1 ? "" : " total"}`;

/** The ask-above amount offered to cover a request and ones like it: its worst case rounded up to two figures, as a prompt a few words longer costs a little more. */
export function askAboveFor(neededMicro: string): string {
  const n = BigInt(neededMicro);
  const step = 10n ** BigInt(Math.max(0, n.toString().length - 2));
  return (((n + step - 1n) / step) * step).toString();
}

export const MAX_ALLOWANCE_MINUTES = 1440;

/** What the allowance form asks for, or what is wrong with it. */
export function readAllowance(d: { amount: string; minutes: string }): { amountMicro: string; minutes: number; errors: { amount?: string; minutes?: string } } {
  const amount = d.amount.trim();
  const minutes = d.minutes.trim();
  const errors: { amount?: string; minutes?: string } = {};
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) errors.amount = "An amount in USDC, such as 0.05";
  if (!/^\d{1,4}$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > MAX_ALLOWANCE_MINUTES) errors.minutes = `Whole minutes, 1 to ${MAX_ALLOWANCE_MINUTES}`;
  return { amountMicro: errors.amount ? "0" : toMicro(amount), minutes: errors.minutes ? 0 : Number(minutes), errors };
}

/** What became of an approval, for the spend log. */
export function approvalWords(a: Pick<ApiApproval, "status" | "reason">): string {
  if (a.reason === "not_approved_in_time") return "not approved in time";
  if (a.reason === "not_used_in_time") return "approved, not used in time";
  if (a.reason === "ask_above_raised") return "no longer needs approval";
  if (a.reason === "allowance") return "covered by your allowance";
  return { pending: "waiting for you", approved: "approved, not used yet", denied: "denied", used: "answered", expired: "expired" }[a.status] ?? a.status;
}

/** What a decision did, when some of it had already been decided or had run out. */
export function decidedText(decision: "approve" | "deny", decided: number, asked: number): string {
  const did = `${decided} ${decision === "approve" ? "approved" : "denied"}`;
  return decided === asked ? did : `${did}, ${asked - decided} no longer waiting`;
}
