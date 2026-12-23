/**
 * The score's gate G (docs/spec.md section 9): 0 for 30 days after an upheld fault, 0.5 on probation, 1 otherwise.
 * Probation ends once an endpoint has 7 days of history, 1,000 organic requests and 5 distinct buyers; it does not
 * restart (a later fault zeroes G instead).
 */
import type { Gate } from "./score";

export const FAULT_GATE_DAYS = 30;
export const PROBATION_MIN_DAYS = 7;
export const PROBATION_MIN_ORGANIC = 1000;
export const PROBATION_MIN_BUYERS = 5;

export interface EndpointHistory {
  /** First UTC day the endpoint served anything (admission traffic included). */
  firstSeenEpoch: number;
  /** Lifetime organic requests attempted, and distinct buyers above the dust line. */
  organicAttempts: number;
  distinctBuyers: number;
  /** Day of the last upheld fault, or null. */
  lastFaultEpoch: number | null;
  /** Day probation ended, once it has. */
  probationEndedEpoch: number | null;
}

export function probationOver(h: EndpointHistory, epoch: number): boolean {
  if (h.probationEndedEpoch !== null && h.probationEndedEpoch <= epoch) return true;
  return epoch - h.firstSeenEpoch >= PROBATION_MIN_DAYS && h.organicAttempts >= PROBATION_MIN_ORGANIC && h.distinctBuyers >= PROBATION_MIN_BUYERS;
}

export function gateFor(h: EndpointHistory | undefined, epoch: number): Gate {
  if (!h) return "probation";
  if (h.lastFaultEpoch !== null && epoch - h.lastFaultEpoch < FAULT_GATE_DAYS) return "fault";
  return probationOver(h, epoch) ? "ok" : "probation";
}
