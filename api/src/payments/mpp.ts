/**
 * MPP `session` for the "solana" method (solana-foundation/mpp-specs specs/methods/solana/draft-solana-session-00.md,
 * over draft-httpauth-payment-01), operator-signed: CUSP meters each response and its operator key signs the
 * cumulative vouchers; the client authenticates each `use` with the reusable payer-signed bearer proof bound at
 * `open`. Ported from `gateway/src/spot/mpp-session.ts` to run in a Worker, on the v2 hub's leg-1 terms: the channel
 * payee (and fee payer and rent payer) is the lifecycle key, the operator key signs vouchers, the splits send 100% to
 * the vault, and the grace is the hub's leg-1 grace.
 *
 * This module builds challenges and verifies credentials; `front-door.ts` does the chain and ledger work.
 */
import { decodeBase58 } from "@cusp/sdk/base58";
import { ed25519 } from "@noble/curves/ed25519";

import { channelAddress, OPEN_SLOT_WINDOW, PAYMENT_CHANNELS_PROGRAM, type SplitEntry } from "./channels";
import { pubkeyBytes, TOKEN_PROGRAM } from "./solana";
import { b64url, challengeId, decodeOpenTx, fromB64url, jcs, OpenTxError, rfc3339, sameSplits, sameString, utf8, type DecodedOpen } from "./wire";

export const PROBLEM_BASE = "https://paymentauth.org/problems/";
export const PAYMENT_RECEIPT_HEADER = "payment-receipt";

export interface SessionTerms {
  realm: string;
  network: "mainnet" | "devnet" | "localnet";
  currency: string;
  decimals: number;
  /** The channel payee: the lifecycle key. Also fee payer and rent payer. */
  payee: string;
  /** The operator key: the channels' voucher signer. */
  operator: string;
  pricePerToken: bigint;
  suggestedDeposit: bigint;
  minimumDeposit: bigint;
  gracePeriodSeconds: number;
  splits: SplitEntry[];
  idleTimeoutSeconds: number;
  challengeTtlMs: number;
  programId?: string;
}

export interface SessionChallenge {
  id: string;
  realm: string;
  method: "solana";
  intent: "session";
  request: string;
  expires: string;
}

export function sessionRequest(t: SessionTerms, hints: { blockhash: string; slot: number }) {
  return {
    amount: t.pricePerToken.toString(),
    currency: t.currency,
    description: "CUSP inference, metered per token",
    minimumDeposit: t.minimumDeposit.toString(),
    recipient: t.payee,
    suggestedDeposit: t.suggestedDeposit.toString(),
    unitType: "token",
    methodDetails: {
      channelProgram: t.programId ?? PAYMENT_CHANNELS_PROGRAM,
      decimals: t.decimals,
      ...(t.splits.length ? { distributionSplits: t.splits.map((s) => ({ recipient: s.recipient, shareBps: s.bps })) } : {}),
      feePayer: true,
      feePayerKey: t.payee,
      gracePeriodSeconds: t.gracePeriodSeconds,
      network: t.network,
      operator: t.operator,
      recentBlockhash: hints.blockhash,
      recentSlot: String(hints.slot),
      tokenProgram: TOKEN_PROGRAM,
      voucherSigner: "operator",
    },
  };
}

export function makeChallenge(secret: Uint8Array, t: SessionTerms, hints: { blockhash: string; slot: number }, nowMs: number): SessionChallenge {
  const request = b64url(jcs(sessionRequest(t, hints)));
  const expires = rfc3339(nowMs + t.challengeTtlMs);
  const base = { realm: t.realm, method: "solana" as const, intent: "session" as const, request, expires };
  return { id: challengeId(secret, base), ...base };
}

export function wwwAuthenticate(c: SessionChallenge): string {
  return `Payment id="${c.id}", realm="${c.realm}", method="${c.method}", intent="${c.intent}", expires="${c.expires}", request="${c.request}"`;
}

export type MppProblem = "malformed-credential" | "invalid-challenge" | "verification-failed";

export class MppError extends Error {
  readonly problem: MppProblem;
  constructor(problem: MppProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

export interface Credential {
  challenge: SessionChallenge & Record<string, unknown>;
  request: ReturnType<typeof sessionRequest>;
  payload: Record<string, unknown>;
}

/** Parse `Authorization: Payment <b64url>` and check the echoed challenge's HMAC binding (and expiry, for `open`). */
export function parseCredential(authorization: string, secret: Uint8Array, nowMs: number): Credential {
  const m = authorization.match(/^Payment\s+([A-Za-z0-9_-]+)$/);
  if (!m) throw new MppError("malformed-credential", "Authorization is not a Payment credential");
  let cred: { challenge?: Record<string, unknown>; payload?: Record<string, unknown> };
  try {
    cred = JSON.parse(utf8(fromB64url(m[1]!)));
  } catch {
    throw new MppError("malformed-credential", "credential is not base64url JSON");
  }
  const c = cred.challenge ?? {};
  const str = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : undefined);
  const id = str("id");
  const realm = str("realm");
  const method = str("method");
  const intent = str("intent");
  const request = str("request");
  const expires = str("expires");
  if (!id || !realm || !method || !intent || !request) throw new MppError("malformed-credential", "credential challenge is incomplete");
  const want = challengeId(secret, { realm, method, intent, request, expires, digest: str("digest"), opaque: str("opaque") });
  if (!sameString(id, want)) throw new MppError("invalid-challenge", "the echoed challenge was not issued by this server or was altered");
  if (method !== "solana" || intent !== "session") throw new MppError("invalid-challenge", "not a solana session challenge");
  const payload = cred.payload ?? {};
  if (payload.action === "open" && expires && Date.parse(expires) <= nowMs) throw new MppError("invalid-challenge", "challenge expired");
  let req: ReturnType<typeof sessionRequest>;
  try {
    req = JSON.parse(utf8(fromB64url(request)));
  } catch {
    throw new MppError("malformed-credential", "challenge request does not decode");
  }
  return { challenge: c as Credential["challenge"], request: req, payload };
}

export interface BearerProof {
  type: "proof";
  challengeId: string;
  payer: string;
  signature: string;
}

/** Verify the session bearer proof: the payer's Ed25519 signature over JCS {channelId, domain, payer, sessionChallengeId}. */
export function verifyProof(auth: unknown, channelId: string): BearerProof {
  const a = auth as Partial<BearerProof> | undefined;
  if (!a || a.type !== "proof" || typeof a.challengeId !== "string" || typeof a.payer !== "string" || typeof a.signature !== "string") {
    throw new MppError("malformed-credential", "authentication must be a session bearer proof");
  }
  const message = new TextEncoder().encode(jcs({ channelId, domain: "mpp-session-auth-v1", payer: a.payer, sessionChallengeId: a.challengeId }));
  let ok = false;
  try {
    ok = ed25519.verify(decodeBase58(a.signature), message, pubkeyBytes(a.payer));
  } catch {
    ok = false;
  }
  if (!ok) throw new MppError("verification-failed", "session bearer proof signature is invalid");
  return a as BearerProof;
}

export interface VerifiedOpen {
  channel: string;
  payer: string;
  deposit: bigint;
  open: DecodedOpen;
  proof: BearerProof;
  splits: SplitEntry[];
}

const u64 = (v: unknown, name: string): bigint => {
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return BigInt(v);
  throw new MppError("malformed-credential", `${name} must be a decimal u64`);
};

/** The open checks of draft-solana-session-00 §"Open" against CUSP's challenge. */
export function verifyOpen(cred: Credential, terms: SessionTerms, currentSlot: bigint): VerifiedOpen {
  const p = cred.payload;
  const d = cred.request.methodDetails;
  if ("bump" in p) throw new MppError("malformed-credential", "open must not carry a bump field");
  if (d.voucherSigner !== "operator" || d.operator !== terms.operator) throw new MppError("invalid-challenge", "challenge terms are not this server's");
  const channelId = String(p.channelId ?? "");
  const proof = verifyProof(p.authentication, channelId);
  if (proof.challengeId !== cred.challenge.id) throw new MppError("verification-failed", "bearer proof is bound to a different challenge");
  if (proof.payer !== p.payer) throw new MppError("verification-failed", "bearer proof payer is not the channel payer");
  let open: DecodedOpen;
  try {
    open = decodeOpenTx(String(p.transaction ?? ""), { feePayer: terms.payee, programId: terms.programId });
  } catch (e) {
    if (e instanceof OpenTxError) throw new MppError("verification-failed", `open transaction refused (${e.code}): ${e.message}`);
    throw e;
  }
  const salt = u64(p.salt, "salt");
  const deposit = u64(p.depositAmount, "depositAmount");
  const openSlot = u64(p.openSlot, "openSlot");
  const recentSlot = u64(d.recentSlot, "recentSlot");
  const splits = (d.distributionSplits ?? []).map((s) => ({ recipient: s.recipient, bps: s.shareBps }));
  const declaredSplits = Array.isArray(p.distributionSplits) ? (p.distributionSplits as { recipient: string; shareBps: number }[]).map((s) => ({ recipient: s.recipient, bps: s.shareBps })) : splits;
  const [pda] = channelAddress({ payer: open.payer, payee: open.payee, mint: open.mint, authorizedSigner: open.authorizedSigner, salt: open.salt, openSlot: open.openSlot }, terms.programId);
  const checks: [boolean, string][] = [
    [open.recentBlockhash === d.recentBlockhash, "transaction does not use the challenged recentBlockhash"],
    [open.payer === p.payer, "transaction payer is not the credential payer"],
    [open.payee === terms.payee && p.payee === terms.payee, "payee is not the challenged recipient"],
    [open.mint === terms.currency && p.mint === terms.currency, "mint is not the challenged currency"],
    [open.authorizedSigner === terms.operator && p.authorizedSigner === terms.operator, "authorized signer is not the challenged operator"],
    [open.salt === salt, "salt does not match the transaction"],
    [open.deposit === deposit, "depositAmount does not match the transaction"],
    [deposit >= terms.minimumDeposit, `deposit ${deposit} is under the minimum ${terms.minimumDeposit}`],
    [open.gracePeriod === terms.gracePeriodSeconds && p.gracePeriodSeconds === terms.gracePeriodSeconds, "grace period is not the challenged one"],
    [open.openSlot === openSlot, "openSlot does not match the transaction"],
    [openSlot <= recentSlot && recentSlot - openSlot <= BigInt(OPEN_SLOT_WINDOW), "openSlot is outside the window of the challenged recentSlot"],
    [openSlot <= currentSlot && currentSlot - openSlot <= BigInt(OPEN_SLOT_WINDOW), "openSlot is outside the window of the current slot"],
    [sameSplits(open.splits, splits) && sameSplits(declaredSplits, splits), "distribution splits are not the challenged ones"],
    [pda === open.channel && channelId === pda, "channelId is not the PDA of the open parameters"],
  ];
  for (const [ok, why] of checks) if (!ok) throw new MppError("verification-failed", why);
  return { channel: pda, payer: open.payer, deposit, open, proof, splits };
}

export function receipt(fields: { channelId: string; challengeId: string; acceptedCumulative: bigint; spent: bigint; idleTimeoutSeconds: number; txHash?: string; refunded?: bigint }, nowMs: number): string {
  return b64url(
    JSON.stringify({
      method: "solana",
      intent: "session",
      reference: fields.channelId,
      status: "success",
      timestamp: rfc3339(nowMs),
      challengeId: fields.challengeId,
      acceptedCumulative: fields.acceptedCumulative.toString(),
      spent: fields.spent.toString(),
      idleTimeoutSeconds: fields.idleTimeoutSeconds,
      ...(fields.txHash ? { txHash: fields.txHash } : {}),
      ...(fields.refunded !== undefined ? { refunded: fields.refunded.toString() } : {}),
    }),
  );
}
