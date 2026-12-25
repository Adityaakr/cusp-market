/**
 * Requests above an agent's ask-above amount (docs/agent-wallets.md, "Approvals"): what is waiting for the owner, what
 * they decided, and what an agent is told. A waiting request needs no decision once the owner lets it through another
 * way, by raising the amount or by an allowance; that is worked out when it is read, so undoing either puts it back.
 */
import { z } from "zod";

import { ApiError } from "../errors";
import { APPROVAL_TTL_MS } from "./policy";

/** D1 binds at most 100 values in one statement. */
export const MAX_DECIDE = 90;
export const MAX_ALLOWANCE_MINUTES = 24 * 60;

const micro = z.string("must be micro-USDC as a string of digits").regex(/^[0-9]{1,12}$/, "must be micro-USDC as a string of digits").refine((s) => /[1-9]/.test(s), "must be more than 0");

/** `POST /v1/approvals/{id}/approve`. */
export const approveBody = z.strictObject({ ask_above_micro: micro.optional() });
/** `POST /v1/approvals/decide`: the owner names the requests they saw, so one that arrives meanwhile is not decided unseen. */
export const decideBody = z.strictObject({
  decision: z.enum(["approve", "deny"], "must be approve or deny"),
  ids: z.array(z.string().max(64), "must be a list of approval ids").min(1, "name at least one approval").max(MAX_DECIDE, `name at most ${MAX_DECIDE} approvals`).transform((ids) => [...new Set(ids)]),
});
/** `POST /v1/keys/{prefix}/allowance`. */
export const allowanceBody = z.strictObject({
  amount_micro: micro,
  minutes: z.number("must be a number of minutes").int("must be whole minutes").min(1, `must be 1 to ${MAX_ALLOWANCE_MINUTES} minutes`).max(MAX_ALLOWANCE_MINUTES, `must be 1 to ${MAX_ALLOWANCE_MINUTES} minutes`),
});

/** Why an approval is in its state, or cannot be used: what an agent branches on. */
export type ApprovalReason =
  /** Nobody decided within the hour. */
  | "not_approved_in_time"
  /** Approved, but the agent did not send the request within the hour. */
  | "not_used_in_time"
  | "denied_by_owner"
  /** Goes through without a decision: the ask-above amount now covers it. */
  | "ask_above_raised"
  /** Goes through without a decision while the allowance lasts. */
  | "allowance"
  | "already_used"
  | "waiting"
  | "unknown_approval"
  | "different_request"
  | "costs_more";

export interface ApprovalState {
  status: "pending" | "approved" | "denied" | "used" | "expired";
  reason: ApprovalReason | null;
}

/** An approval as its owner and its agent read it now. `askAboveMicro` null: the key asks for nothing any more. */
export function approvalState(a: { status: string; needed_micro: string; used_at: number | null; expires_at: number }, key: { askAboveMicro: string | null; allowanceLeftMicro?: string | null }, now: number): ApprovalState {
  if (a.used_at) return { status: "used", reason: null };
  if (a.status === "denied") return { status: "denied", reason: "denied_by_owner" };
  const over = now >= a.expires_at;
  if (a.status === "approved") return over ? { status: "expired", reason: "not_used_in_time" } : { status: "approved", reason: null };
  // What happened is settled before the key's rules now are looked at, so changing them later does not rewrite the log.
  if (over) return { status: "expired", reason: "not_approved_in_time" };
  const needed = BigInt(a.needed_micro);
  if (key.askAboveMicro === null || needed <= BigInt(key.askAboveMicro)) return { status: "approved", reason: "ask_above_raised" };
  if (key.allowanceLeftMicro && needed <= BigInt(key.allowanceLeftMicro)) return { status: "approved", reason: "allowance" };
  return { status: "pending", reason: null };
}

export interface ApprovalRow {
  id: string;
  key_hash: string;
  body_hash: string;
  created_at: number;
  status: string;
  model: string;
  needed_micro: string;
  decided_at: number | null;
  used_at: number | null;
  expires_at: number;
  prefix: string | null;
  name: string | null;
  /** The key's ask-above amount now, straight from the database rather than an isolate's key cache. */
  ask_above: string | null;
  revoked_at: number | null;
  /** Set when the key is registered on Solana, where its rules are signed. */
  agent_key: string | null;
}

const SELECT = "SELECT p.id, p.key_hash, p.body_hash, p.created_at, p.status, p.model, p.needed_micro, p.decided_at, p.used_at, p.expires_at, k.prefix, k.name, k.approval_above_micro AS ask_above, k.revoked_at, k.agent_key FROM agent_approvals p LEFT JOIN api_keys k ON k.hash = p.key_hash";

export const findApproval = (db: D1Database, account: string, id: string) => db.prepare(`${SELECT} WHERE p.id = ? AND p.account = ?`).bind(id.slice(0, 64), account).first<ApprovalRow>();

/** The account's approvals, newest first; `pending` for undecided ones still in time, of keys that still work. */
export async function listApprovals(db: D1Database, account: string, pending: boolean, limit: number, now: number): Promise<ApprovalRow[]> {
  const { results } = await db
    .prepare(`${SELECT} WHERE p.account = ?${pending ? " AND p.status = 'pending' AND p.expires_at > ? AND k.revoked_at IS NULL" : ""} ORDER BY p.created_at DESC LIMIT ?`)
    .bind(...(pending ? [account, now] : [account]), limit)
    .all<ApprovalRow>();
  return results;
}

export const approvalView = (a: ApprovalRow, now: number, allowanceLeftMicro: string | null = null) => ({
  id: a.id,
  key_prefix: a.prefix,
  key_name: a.name,
  created_at: a.created_at,
  ...approvalState(a, { askAboveMicro: a.ask_above, allowanceLeftMicro }, now),
  model: a.model,
  needed_micro: a.needed_micro,
  decided_at: a.decided_at,
  used_at: a.used_at,
  expires_at: a.expires_at,
});

/** Decide the waiting requests among `ids`; returns the ones this call decided. */
export async function decideApprovals(db: D1Database, account: string, ids: string[], decision: "approve" | "deny", now: number): Promise<string[]> {
  const { results } = await db
    .prepare(`UPDATE agent_approvals SET status = ?, decided_at = ? WHERE account = ? AND status = 'pending' AND expires_at > ? AND id IN (${ids.map(() => "?").join(", ")}) RETURNING id`)
    .bind(decision === "approve" ? "approved" : "denied", now, account, now, ...ids)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/**
 * Raise the key's ask-above amount, never lower it, and only on a key that has one. Returns the amount before and after
 * for the owner to undo, or null when nothing changed.
 */
export async function raiseAskAbove(db: D1Database, account: string, keyHash: string, toMicro: string): Promise<{ previous_micro: string; micro: string } | null> {
  const k = await db.prepare("SELECT approval_above_micro AS above FROM api_keys WHERE hash = ? AND account = ? AND revoked_at IS NULL").bind(keyHash, account).first<{ above: string | null }>();
  if (!k?.above || BigInt(k.above) >= BigInt(toMicro)) return null;
  // Compared with what was read, so an edit made at the same moment is not overwritten.
  const r = await db.prepare("UPDATE api_keys SET approval_above_micro = ? WHERE hash = ? AND approval_above_micro = ?").bind(toMicro, keyHash, k.above).run();
  return r.meta.changes ? { previous_micro: k.above, micro: toMicro } : null;
}

/**
 * Refuses a new ask-above amount that would not cover the request it is meant to cover, or that would leave an agent
 * registered on Solana with rules its owner has not signed: it would be refused everything until they sign.
 */
export function checkAskAbove(a: ApprovalRow, toMicro: string): void {
  if (a.agent_key) throw new ApiError(409, "invalid_request_error", "rules_signed_onchain", "this agent's rules are signed on Solana, so a new ask-above amount needs its owner's signature: change approval_above_micro and sign it. To stop the asking for a while, give it an allowance, which is not a rule");
  if (BigInt(toMicro) < BigInt(a.needed_micro)) throw new ApiError(400, "invalid_request_error", "ask_above_too_low", `ask_above_micro must be at least ${a.needed_micro}, what this request may cost`, { needed_micro: a.needed_micro });
}

/** The waiting request for this body, or a new one. An agent asking again for the same body gets the one it has. */
export async function askOwner(db: D1Database, ask: { id: string; account: string; keyHash: string; bodyHash: string; model: string; worst: bigint }, now: number): Promise<{ id: string; expires_at: number }> {
  const waiting = await db
    .prepare("SELECT id, expires_at FROM agent_approvals WHERE key_hash = ? AND body_hash = ? AND status = 'pending' AND expires_at > ? AND CAST(needed_micro AS INTEGER) >= ? LIMIT 1")
    .bind(ask.keyHash, ask.bodyHash, now, Number(ask.worst))
    .first<{ id: string; expires_at: number }>();
  if (waiting) return waiting;
  const expires = now + APPROVAL_TTL_MS;
  await db
    .prepare("INSERT INTO agent_approvals (id, account, key_hash, body_hash, model, needed_micro, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)")
    .bind(ask.id, ask.account, ask.keyHash, ask.bodyHash, ask.model, ask.worst.toString(), now, expires)
    .run();
  return { id: ask.id, expires_at: expires };
}

/** A request that was answered without using its approval (an allowance or a raised amount covered it) is done, not left to expire. */
export async function closeAnswered(db: D1Database, keyHash: string, bodyHash: string, now: number): Promise<void> {
  await db.prepare("UPDATE agent_approvals SET status = 'approved', decided_at = COALESCE(decided_at, ?), used_at = ? WHERE key_hash = ? AND body_hash = ? AND status IN ('pending', 'approved') AND used_at IS NULL AND expires_at > ?").bind(now, now, keyHash, bodyHash, now).run();
}
