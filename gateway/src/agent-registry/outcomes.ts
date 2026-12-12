/**
 * Outcomes from the gateway's own records, for the attestor to write to the Solana Agent Registry.
 */
import type { CuspOutcome } from "@cusp/sdk/agent-registry";

import type { SettlerEvent } from "../spot/settler";

/**
 * A spot settlement outcome from the settler's `settled` event: the watermark moved from `previouslySettled` to
 * `cumulative`, by the transaction in `signature`. Other events (and a settle that moved nothing) give null.
 */
export function settlementOutcome(ev: SettlerEvent, cuspProvider: string): CuspOutcome | null {
  if (ev.kind !== "settled") return null;
  const { cumulative, previouslySettled, signature } = ev.detail as { cumulative?: unknown; previouslySettled?: unknown; signature?: unknown };
  if (typeof signature !== "string" || cumulative == null || previouslySettled == null) return null;
  const amount = BigInt(String(cumulative)) - BigInt(String(previouslySettled));
  if (amount <= 0n) return null;
  return { kind: "settlement", lane: "spot", cuspProvider, channel: ev.channel, amount: amount.toString(), signature, at: Math.floor(ev.at / 1000) };
}
