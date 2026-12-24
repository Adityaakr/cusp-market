/**
 * What is recorded for one request. This is the field contract the harness proposes for receipts and provider stats
 * (README, "Fields"). Client times are measured where the buyer is; node times come from the signed receipt; engine
 * times come from the engine when it reports them. A value nobody reported is null, never 0.
 */

/**
 * - `ok`: the reply finished.
 * - `timeout`: the client's own time limit passed. Counted apart from latency, so a run cannot look faster by hanging.
 * - `rate_limited`: HTTP 429.
 * - `rejected`: refused before any output (busy, no provider, bad request, no balance).
 * - `error`: it broke after it was accepted, or the connection failed.
 */
export type Outcome = "ok" | "timeout" | "rate_limited" | "rejected" | "error";
export const OUTCOMES: Outcome[] = ["ok", "timeout", "rate_limited", "rejected", "error"];

export interface ClientTiming {
  /** Request sent to the first output token: network, queue and prompt work. */
  ttftMs: number | null;
  /** (last token - first token) / (N - 1), with N from the reported usage. */
  meanGapMs: number | null;
  /** 95th percentile and longest wait between two arrivals of output, as a reader sees them. */
  p95GapMs: number | null;
  maxGapMs: number | null;
  /** Request sent to the last output token. */
  lastTokenMs: number | null;
  /** Request sent to the end of the stream (with the receipt, at the gateway). */
  totalMs: number;
}

export interface NodeTiming {
  /** From the signed receipt. */
  ttftMs: number | null;
  latencyMs: number | null;
  /** From the engine's own `timings` object, where it sends one (llama.cpp and the stub). */
  queueMs: number | null;
  prefillMs: number | null;
  decodeMs: number | null;
}

/** The gateway's own clock, from GET /v1/generation: neither the buyer nor the node can set it. */
export interface GatewayTiming {
  /** Accepted by the gateway to sent to the node, to the first output token, and to the last frame. */
  queueMs: number | null;
  ttftMs: number | null;
  totalMs: number | null;
}

export interface TokenCounts {
  prompt: number;
  /** Prompt tokens served from the prefix cache, as the engine reported them; null when it reported nothing. */
  cached: number | null;
  completion: number;
}

export interface RequestRecord {
  /** Index in the trace: the pairing key when two runs are compared. */
  i: number;
  atMs: number;
  /** How late the harness sent it. A large lag means the harness was overloaded, not the server. */
  lagMs: number;
  q: string;
  doc: string | null;
  job: string | null;
  outcome: Outcome;
  httpStatus: number | null;
  error: string | null;
  client: ClientTiming;
  node: NodeTiming;
  /** Null for a run against an engine, or when the gateway gave no timing. */
  gateway: GatewayTiming | null;
  tokens: TokenCounts | null;
  finishReason: string | null;
  reply: string | null;
  /** The reply is correct (quality.ts). */
  correct: boolean;
  /** The reply met every latency target. */
  onTime: boolean;
  /** Gateway only: micro-USDC billed, who served it, and whether the receipt checks passed here. */
  billedMicro: string | null;
  provider: string | null;
  requestId: string | null;
  receiptOk: boolean | null;
}

/** The latency targets a reply must meet to count. A null target is not applied. */
export interface Slo {
  ttftMs: number | null;
  meanGapMs: number | null;
  lastTokenMs: number | null;
}

/**
 * The first two are the reputation score's own targets (verifier/src/score/window.ts: SLO_TTFT_MS, and SLO_TPS as a
 * gap), so a pass here means what it means there. A test keeps them equal.
 */
export const DEFAULT_SLO: Slo = { ttftMs: 3000, meanGapMs: 100, lastTokenMs: 15_000 };

/** Whether a finished reply met the targets. A target whose measurement is missing is missed, except the gap of a one-token reply. */
export function meetsSlo(t: ClientTiming, completionTokens: number, slo: Slo): boolean {
  const within = (v: number | null, max: number | null) => max === null || (v !== null && v <= max);
  return within(t.ttftMs, slo.ttftMs) && (completionTokens <= 1 || within(t.meanGapMs, slo.meanGapMs)) && within(t.lastTokenMs, slo.lastTokenMs);
}

/** A reply counts toward goodput when it finished, is correct and is on time. */
export const passes = (r: Pick<RequestRecord, "outcome" | "correct" | "onTime">): boolean => r.outcome === "ok" && r.correct && r.onTime;
