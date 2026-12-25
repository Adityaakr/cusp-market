/**
 * Headers an agent reads on every chat answer, next to the key's own cap headers (keys/policy.ts `keyHeaders`):
 *
 *   cusp-receipt-url         where the answer's signed receipt, countersignature and later its anchor proof are kept
 *   cusp-funds-left-micro    what the paying credits or channel have left after this answer
 *   cusp-budget-left-micro   the least of that and each key cap's remainder: what the caller may still spend
 *
 * Until the cost is known (a stream), the request's hold, the most it can cost, counts as spent. Pure, so it is unit
 * tested without Workers.
 */

export const AGENT_HEADERS = ["cusp-receipt-url", "cusp-funds-left-micro", "cusp-budget-left-micro"];

export interface AnswerHeaderInput {
  /** The gateway's public origin, e.g. https://api.cusp.fi. */
  origin: string;
  requestId: string | null;
  holdMicro: string;
  /** Null until known (a stream). */
  costMicro: string | null;
  /** From the hold: what the source paying has left with the hold counted as spent. */
  fundsLeftMicro?: string;
  /** The key's cap headers already computed for this answer. */
  keyHeaders?: Record<string, string>;
}

export function answerHeaders(i: AnswerHeaderInput): Record<string, string> {
  const out: Record<string, string> = {};
  if (i.requestId) out["cusp-receipt-url"] = `${i.origin.replace(/\/+$/, "")}/v1/generation?id=${encodeURIComponent(i.requestId)}`;
  const lefts: bigint[] = [];
  if (i.fundsLeftMicro !== undefined) {
    const unused = i.costMicro === null ? 0n : BigInt(i.holdMicro) - BigInt(i.costMicro);
    const funds = BigInt(i.fundsLeftMicro) + (unused > 0n ? unused : 0n);
    out["cusp-funds-left-micro"] = funds.toString();
    lefts.push(funds);
  }
  for (const name of ["cusp-key-daily-left-micro", "cusp-key-total-left-micro"]) {
    const v = i.keyHeaders?.[name];
    if (v !== undefined) lefts.push(BigInt(v));
  }
  if (lefts.length) out["cusp-budget-left-micro"] = lefts.reduce((a, b) => (b < a ? b : a)).toString();
  return out;
}
