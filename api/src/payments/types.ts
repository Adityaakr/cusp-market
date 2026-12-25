/**
 * The payment engine's contract with the rest of `api/` (docs/spec.md section 7). Lane M (payments) owns this
 * directory. Money crosses Durable Object RPC as decimal strings of micro-USDC.
 *
 * The gateway resolves who pays, reserves the worst case before routing (`hold`), bills the actual cost after the
 * receipt (`capture`) or nothing on failure (`release`), and pushes the provider's leg-2 voucher to its node
 * (`creditProvider`).
 */
import type { SignedReceiptV1 } from "@cusp/sdk/receipt-v1";
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

export type { SignedReceiptV1, VoucherFrame };

/** How a request is paid (docs/spec.md section 7). */
export type PaymentMode = "credits" | "operator" | "session" | "x402" | "mpp";

/** A Foundation channel voucher as it travels in JSON: `x-cusp-voucher`, `voucher` frames, settler input. */
export interface ChannelVoucher {
  /** Channel PDA, base58. */
  channel: string;
  /** Cumulative base units (micro-USDC), decimal string. */
  cumulative: string;
  /** Unix seconds as a decimal string; "0" means it never expires. */
  expiresAt: string;
  /** The channel's `authorized_signer`, base58. */
  signer: string;
  /** Hex ed25519 signature over the 50-byte voucher payload. */
  signature: string;
}

/**
 * Who pays for a request. One `ChannelSession` (the `AccountLedger` Durable Object) holds one account (credits and
 * its operator-mode channel) or one session-mode channel; `sessionKeyOf` names it.
 */
export interface AccountRef {
  /** Account id: the wallet pubkey for wallet accounts. */
  id: string;
  /** Session mode only: the buyer's channel (`x-cusp-channel`) and the voucher sent with this request (`x-cusp-voucher`). */
  session?: { channel: string; voucher: ChannelVoucher | null; flat?: boolean };
}

export interface Hold {
  requestId: string;
  account: string;
  mode: PaymentMode;
  amountMicro: string;
  /** The `ChannelSession` that holds it; `acct:<id>` or `chan:<channel>`. Absent means `acct:<account>`. */
  session?: string;
  /** Channel modes: the leg-1 channel the hold is on. */
  channel?: string | null;
}

export type HoldCode = "payment_required" | "invalid_voucher" | "channel_closing" | "request_done" | "unknown_channel" | "channel_refused" | "daily_cap" | "key_cap" | "key_total_cap" | "agent_paused" | "agent_revoked" | "agents_stopped" | "agent_rate_limit" | "approval_required";

/**
 * What the owner set on an API key (or on every key of the account, as `*`) that must take effect at once: the ledger
 * object refuses the key's holds while it is set, whatever an isolate's key cache still says. Unix ms; null clears.
 */
export interface KeyState {
  pausedAt?: number | null;
  revokedAt?: number | null;
  stoppedAt?: number | null;
  allowance?: KeyAllowance | null;
}

/**
 * What the owner lets a key spend for a while on requests that would otherwise ask them first. `usedMicro` is what those
 * requests were billed. It lifts only the asking: every cap still binds.
 */
export interface KeyAllowance {
  id: string;
  amountMicro: string;
  usedMicro: string;
  createdAt: number;
  expiresAt: number;
}

/** What one API key has spent, with what its requests in flight may still cost. Micro-USDC as decimal strings. */
export interface KeySpend {
  todayMicro: string;
  totalMicro: string;
  heldMicro: string;
  /** The allowance running now, and what is left of it with its requests in flight counted. */
  allowance?: KeyAllowance & { leftMicro: string };
}

/** Limits on what may be billed, counting requests still in flight. Micro-USDC as decimal strings. */
export interface SpendCaps {
  /** For the whole account, per UTC day. */
  dailyMicro?: string;
  /** The API key paying, and its own limits (per UTC day, and over its life) when the owner set them. */
  key?: string;
  keyDailyMicro?: string | null;
  keyTotalMicro?: string | null;
  /** What the key spent and holds in its other ledgers (an agent paying from credits and from its own channel): counts against both caps. */
  keyElsewhere?: KeySpend;
  /** Requests the key may start per rolling minute; this hold counts as one when it is taken. */
  keyRatePerMin?: number | null;
  /** This request is above the key's ask-above amount and nobody approved it: only the key's allowance can cover it. */
  keyNeedsAllowance?: boolean;
}

export type HoldResult =
  /**
   * `key`: the paying key's spend with this hold counted, when the caps named a key. `fundsLeftMicro`: what the source
   * paying (credits, or the channel) has left with this hold counted as spent; absent on a replayed hold.
   */
  | { ok: true; hold: Hold; key?: KeySpend; fundsLeftMicro?: string }
  | { ok: false; availableMicro: string; neededMicro: string; code?: HoldCode; reason?: string; retryAfterS?: number; at?: number };

export interface Capture {
  requestId: string;
  billedMicro: string;
  mode: PaymentMode;
  /** Set for channel modes: the leg-1 channel and the cumulative amount now owed on it. */
  channel: string | null;
  cumulativeMicro: string | null;
  /** True when the actual cost was above the hold and was cut to it (max_tokens leaked: log it). */
  capped?: boolean;
  /** True when this requestId was already captured and nothing changed. */
  replay?: boolean;
  /** Operator mode: the cumulative voucher CUSP's operator key signed after this capture. */
  voucher?: ChannelVoucher | null;
}

export interface ChannelView {
  address: string;
  kind: "operator" | "session";
  status: "open" | "closing" | "closed";
  depositMicro: string;
  spentMicro: string;
  settledMicro: string;
  /** The highest signed cumulative: what the buyer signed (session) or what CUSP signed (operator). */
  voucherMicro: string;
  availableMicro: string;
  /** The channel's on-chain payer, when CUSP recorded it at attach. */
  payer?: string;
}

export interface BalanceView {
  account: string;
  creditsMicro: string;
  heldMicro: string;
  spentMicro: string;
  starterGranted: boolean;
  channel?: ChannelView | null;
}

export interface QuoteResult {
  ok: boolean;
  mode: PaymentMode | null;
  availableMicro: string;
  reason?: string;
}

export interface PaymentEngine {
  hold(account: AccountRef, requestId: string, worstCaseMicro: bigint): Promise<HoldResult>;
  capture(hold: Hold, actualMicro: bigint, receipt: SignedReceiptV1): Promise<Capture>;
  release(hold: Hold): Promise<void>;
  creditProvider(provider: string, amountMicro: bigint, requestId: string): Promise<VoucherFrame | null>;
}

/** A request the engine refuses for a reason other than balance: unknown hold, receipt mismatch, refused channel. */
export class PaymentError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "PaymentError";
    this.code = code;
    this.status = status;
  }
}
