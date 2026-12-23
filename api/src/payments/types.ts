/**
 * The payment engine interface the gateway core calls (docs/spec.md section 7). Lane M (payments) owns this
 * directory: the first implementation here is the `credits` mode only; operator, session, x402 and MPP modes and the
 * leg-2 provider channels plug in behind the same calls.
 */
import type { SignedReceiptV1 } from "@cusp/sdk/receipt-v1";
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

export type PaymentMode = "credits" | "operator" | "session" | "x402" | "mpp";

export interface AccountRef {
  /** Account id: the wallet pubkey for wallet accounts. */
  id: string;
}

export interface Hold {
  requestId: string;
  account: string;
  mode: PaymentMode;
  amountMicro: string;
}

export type HoldResult = { ok: true; hold: Hold } | { ok: false; availableMicro: string; neededMicro: string };

export interface Capture {
  requestId: string;
  billedMicro: string;
  mode: PaymentMode;
  /** Set for channel modes: the leg-1 channel and the cumulative amount now owed on it. */
  channel: string | null;
  cumulativeMicro: string | null;
}

export interface BalanceView {
  account: string;
  creditsMicro: string;
  heldMicro: string;
  spentMicro: string;
  starterGranted: boolean;
}

export interface PaymentEngine {
  hold(account: AccountRef, requestId: string, worstCaseMicro: bigint): Promise<HoldResult>;
  capture(hold: Hold, actualMicro: bigint, receipt: SignedReceiptV1): Promise<Capture>;
  release(hold: Hold): Promise<void>;
  creditProvider(provider: string, amountMicro: bigint, requestId: string): Promise<VoucherFrame | null>;
}
