/**
 * Free credits: when a balance counts as nearly empty, and plain words for what the faucet and the gateway say
 * about money. The gateway's own error text names endpoints and payment schemes; people see these lines instead.
 */
import type { ApiBalance } from "./api-types";

/** The gateway tops up balances under its FAUCET_BELOW_MICRO (default 0.10 USDC); the app offers a claim below this. */
export const FAUCET_BELOW_MICRO = 100_000n;

/** The faucet rule, said plainly. */
export const FAUCET_RULE = "One claim per wallet every 24 hours, when your balance is nearly empty.";

/** Credits free to spend now: granted credits less what is held for requests in flight. */
export function availableMicro(b: Pick<ApiBalance, "creditsMicro" | "heldMicro"> | null | undefined): bigint {
  if (!b) return 0n;
  const v = BigInt(b.creditsMicro || "0") - BigInt(b.heldMicro || "0");
  return v > 0n ? v : 0n;
}

/** Whether the faucet would top this balance up. */
export function canClaim(b: Pick<ApiBalance, "creditsMicro" | "heldMicro"> | null | undefined): boolean {
  return availableMicro(b) < FAUCET_BELOW_MICRO;
}

/** Whether an error means the account has run out of credits. */
export function isOutOfCredits(e: unknown): boolean {
  const x = e as { status?: number; code?: string } | null;
  return !!x && (x.code === "insufficient_balance" || x.status === 402);
}

function when(at: number, now: number): string {
  const h = Math.max(1, Math.round((at - now) / 3_600_000));
  return h <= 1 ? "in about an hour" : `in about ${h} hours`;
}

/** What to tell someone whose claim did not go through. `null` means there is nothing to report. */
export function faucetMessage(e: unknown, now = Date.now()): string {
  const x = (e ?? {}) as { status?: number; code?: string; retryAt?: number | null; message?: string };
  switch (x.code) {
    case "faucet_wallet_limit":
      return x.retryAt ? `This wallet already claimed its free credits. The next claim opens ${when(x.retryAt, now)}.` : "This wallet already claimed its free credits in the last 24 hours.";
    case "faucet_has_credits":
      return "You still have credits to spend. Free credits top up balances that are nearly empty.";
    case "faucet_network_limit":
      return "Your network has claimed its free credits for the day. You can still pay per request from your own wallet.";
    case "faucet_daily_budget":
      return "The free credits for the day are all claimed. You can still pay per request from your own wallet.";
    case "faucet_off":
      return "This gateway does not hand out free credits.";
  }
  if (x.status === 401) return "Your session ended. Sign in again to claim credits.";
  if (x.status === 503 || x.code === "chain_unavailable") return "The gateway is busy right now. Try again in a moment.";
  return "The credits could not be claimed right now. Try again in a moment.";
}

/** Plain words for an error from a chat request. */
export function chatErrorMessage(e: unknown): string {
  const x = (e ?? {}) as { status?: number; code?: string; message?: string; name?: string };
  if (isOutOfCredits(x)) return "You are out of credits for this request.";
  switch (x.code) {
    case "no_provider_available":
      // The gateway already tried every other live model that fits.
      return "No live model can take this message right now. If you set routing limits, loosen them; otherwise try again in a moment.";
    case "rate_limited":
      return "Too many requests at once. Wait a moment and send again.";
    case "context_length_exceeded":
      return "This conversation is too long for the model. Start a new chat.";
  }
  if (x.status === 401) return "Your session ended. Sign in again to keep chatting.";
  if (x.status === 503 || x.code === "chain_unavailable") return "The network is busy right now. Try again in a moment.";
  if (x.name === "SampleOnlyError" || x.name === "TypeError") return x.message || "The gateway could not be reached.";
  // A gateway message that names endpoints, headers or payment schemes is not for people.
  const m = x.message ?? "";
  return m && !/\/v1\/|x402|POST |GET |https?:\/\/|x-cusp/i.test(m) ? m.charAt(0).toUpperCase() + m.slice(1) : "The request did not go through. Try again in a moment.";
}

/** The coin's name as the app shows it: the gateway's "CUSP test USDC" reads "CUSP USDC". */
export function coinName(name: string): string {
  return name.replace(/\btest\s+USDC\b/i, "USDC");
}
