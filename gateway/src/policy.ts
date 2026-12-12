/**
 * The gateway's money-safety rules, kept free of I/O so each one is tested on its own (test/policy.test.ts):
 * request validation against a model manifest, the failure taxonomy, miss sizing and caps, generation deadlines,
 * metering with the gateway's own tokenizer, one request in flight per channel, and request-nonce replay.
 *
 * Seams for later milestones, each named where it plugs in:
 * - manifests come from a static table until the model registry (M4) supplies them per endpoint;
 * - a provider 4xx on a validated request is held for verifier replay (M4) instead of becoming a miss;
 * - a 429 counts against the block's throughput floor (`minTpm`) until floor shares per channel arrive (M9).
 */
import { countTokens, promptTokens, STUB_DEFAULT_TOKENS, STUB_MAX_TOKENS } from "./shared/stub-llm";

// ---------------------------------------------------------------- manifests and validation

export interface Tokenizer {
  /** Prompt tokens for a chat request, chat template included. */
  prompt(messages: { role: string; content: string }[]): number;
  completion(text: string): number;
}

export interface ModelManifest {
  contextTokens: number;
  maxOutputTokens: number;
  /** Used for the reservation when a request sets no `max_tokens`. */
  defaultMaxTokens: number;
  /** Median completion length, for sizing a miss until enough completions are observed. */
  p50CompletionTokens: number;
  /** Declared decode rate, tokens per second; sets the deadline until streaming replaces it with TTFT and stall SLAs. */
  decodeTps: number;
  /** Declared prefill rate, tokens per second. */
  prefillTps: number;
  /** The model's tokenizer, when the gateway has it. Without one the gateway cannot meter independently. */
  tokenizer: Tokenizer | null;
  source: "stub" | "default";
}

const STUB_TOKENIZER: Tokenizer = { prompt: promptTokens, completion: countTokens };

/** The labelled stub models: the gateway runs the same tokenizer as the stub server. */
export const STUB_MANIFEST: ModelManifest = {
  contextTokens: 8_192,
  maxOutputTokens: STUB_MAX_TOKENS,
  defaultMaxTokens: STUB_DEFAULT_TOKENS,
  p50CompletionTokens: 128,
  decodeTps: 20,
  prefillTps: 2_000,
  tokenizer: STUB_TOKENIZER,
  source: "stub",
};

/** Conservative limits for a model with no manifest yet; it has no tokenizer, so it cannot carry real money. */
export const DEFAULT_MANIFEST: ModelManifest = {
  contextTokens: 131_072,
  maxOutputTokens: 32_768,
  defaultMaxTokens: 1_024,
  p50CompletionTokens: 256,
  decodeTps: 15,
  prefillTps: 1_000,
  tokenizer: null,
  source: "default",
};

export function manifestFor(modelId: string): ModelManifest {
  return modelId.startsWith("cusp-stub/") ? STUB_MANIFEST : DEFAULT_MANIFEST;
}

export interface NormalizedChat {
  model: string;
  messages: { role: string; content: string }[];
  max_tokens?: number;
  temperature?: number;
  seed?: number;
}

export type Validation =
  | { ok: true; body: NormalizedChat; promptTokens: number; maxTokens: number }
  | { ok: false; message: string; param?: string };

const ROLES = new Set(["system", "user", "assistant"]);
/** Top-level fields the gateway accepts. `user` is accepted and dropped: providers never see buyer identity. */
const FIELDS = new Set(["model", "messages", "max_tokens", "temperature", "seed", "stream", "user"]);

/**
 * Check a chat request against the model's manifest before it is routed. A request that fails here is answered
 * 400 by the gateway: it reaches no provider and can never become a miss.
 */
export function validateChat(raw: unknown, m: ModelManifest): Validation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "body must be a JSON object" };
  const b = raw as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!FIELDS.has(k)) return { ok: false, message: `unsupported parameter: ${k}`, param: k };
  if (typeof b.model !== "string" || !b.model) return { ok: false, message: "model is required", param: "model" };
  if (b.stream !== undefined && b.stream !== false) return { ok: false, message: "this gateway does not stream yet; send stream: false", param: "stream" };
  if (!Array.isArray(b.messages) || b.messages.length === 0) return { ok: false, message: "messages must be a non-empty array", param: "messages" };
  const messages: { role: string; content: string }[] = [];
  for (const [i, msg] of (b.messages as unknown[]).entries()) {
    if (!msg || typeof msg !== "object") return { ok: false, message: `messages[${i}] must be an object`, param: "messages" };
    const mm = msg as Record<string, unknown>;
    const extra = Object.keys(mm).find((k) => k !== "role" && k !== "content");
    if (extra) return { ok: false, message: `messages[${i}].${extra} is not supported; send role and content`, param: "messages" };
    if (typeof mm.role !== "string" || !ROLES.has(mm.role)) return { ok: false, message: `messages[${i}].role must be system, user or assistant`, param: "messages" };
    if (typeof mm.content !== "string") return { ok: false, message: `messages[${i}].content must be a string`, param: "messages" };
    messages.push({ role: mm.role, content: mm.content });
  }
  const out: NormalizedChat = { model: b.model, messages };
  if (b.max_tokens !== undefined && b.max_tokens !== null) {
    if (!Number.isInteger(b.max_tokens) || (b.max_tokens as number) < 1) return { ok: false, message: "max_tokens must be a positive integer", param: "max_tokens" };
    if ((b.max_tokens as number) > m.maxOutputTokens) return { ok: false, message: `max_tokens ${b.max_tokens} is over this model's limit of ${m.maxOutputTokens}`, param: "max_tokens" };
    out.max_tokens = b.max_tokens as number;
  }
  if (b.temperature !== undefined && b.temperature !== null) {
    if (typeof b.temperature !== "number" || b.temperature < 0 || b.temperature > 2) return { ok: false, message: "temperature must be between 0 and 2", param: "temperature" };
    out.temperature = b.temperature;
  }
  if (b.seed !== undefined && b.seed !== null) {
    if (!Number.isInteger(b.seed)) return { ok: false, message: "seed must be an integer", param: "seed" };
    out.seed = b.seed as number;
  }
  const maxTokens = out.max_tokens ?? m.defaultMaxTokens;
  // Without the model's tokenizer, characters / 4 is the usual upper estimate for the context check.
  const prompt = m.tokenizer ? m.tokenizer.prompt(messages) : Math.ceil(messages.reduce((n, x) => n + x.content.length, 0) / 4);
  if (prompt + maxTokens > m.contextTokens) {
    return { ok: false, message: `prompt (${prompt} tokens) plus max_tokens (${maxTokens}) exceeds the ${m.contextTokens}-token context`, param: "messages" };
  }
  return { ok: true, body: out, promptTokens: prompt, maxTokens };
}

// ---------------------------------------------------------------- deadlines

/** Upper bound on any one non-streamed generation. */
export const MAX_GENERATION_MS = 600_000;

/**
 * How long a provider gets for a non-streamed request: a base, the prompt at the declared prefill rate, and
 * `max_tokens` at the declared decode rate with 25% slack. A fixed 15 s cut off any answer longer than about 600
 * tokens at 40 tok/s and recorded the provider's finished work as a miss.
 */
export function generationTimeoutMs(promptTokens: number, maxTokens: number, m: Pick<ModelManifest, "decodeTps" | "prefillTps">, baseMs = 10_000): number {
  const ms = baseMs + Math.ceil((promptTokens / m.prefillTps) * 1000) + Math.ceil((maxTokens / m.decodeTps) * 1000 * 1.25);
  return Math.min(ms, MAX_GENERATION_MS);
}

// ---------------------------------------------------------------- failure taxonomy

export type OutcomeKind =
  /** Connection refused, TLS error, reset. */
  | "unreachable"
  /** No answer before the deadline. */
  | "timeout"
  /** Provider 5xx. */
  | "server_error"
  /** Provider 429 while the block is under its guaranteed throughput. */
  | "capacity_within_floor"
  /** Provider 429 above the block's guaranteed throughput. */
  | "capacity_above_floor"
  /** Provider 4xx on a request the gateway validated: held for verifier replay. */
  | "provider_rejected"
  /** 2xx without a receipt, or a receipt that fails verification: an attestation event. */
  | "receipt_invalid";

export interface OutcomeClass {
  kind: OutcomeKind;
  /** Counts against the provider's uptime. */
  uptimeFailure: boolean;
  /** Recorded as missed tokens, refundable with a penalty at settlement. */
  miss: boolean;
  /** Not decided by the gateway: waits for the verifier to replay the request on a reference deployment. */
  heldForReplay: boolean;
  /** Feeds the provider's attestation evidence. */
  attestation: boolean;
}

/** ARC 3.5's taxonomy: which provider failures are misses (money) and which are uptime or attestation events. */
export function classifyFailure(kind: OutcomeKind): OutcomeClass {
  switch (kind) {
    case "unreachable":
    case "timeout":
    case "server_error":
    case "capacity_within_floor":
      return { kind, uptimeFailure: kind !== "capacity_within_floor", miss: true, heldForReplay: false, attestation: false };
    case "capacity_above_floor":
      return { kind, uptimeFailure: false, miss: false, heldForReplay: false, attestation: false };
    case "provider_rejected":
      return { kind, uptimeFailure: false, miss: false, heldForReplay: true, attestation: false };
    case "receipt_invalid":
      return { kind, uptimeFailure: true, miss: false, heldForReplay: false, attestation: true };
  }
}

export function kindForStatus(status: number, withinFloor: boolean): OutcomeKind {
  if (status === 429) return withinFloor ? "capacity_within_floor" : "capacity_above_floor";
  if (status >= 500) return "server_error";
  return "provider_rejected";
}

// ---------------------------------------------------------------- miss sizing and caps

/**
 * A miss is sized at the prompt plus the smaller of `max_tokens` and the model's median completion, never at the
 * buyer's own `max_tokens` alone: a buyer cannot inflate a refund by asking for a long answer.
 */
export function missTokens(promptTokens: number, maxTokens: number, p50: number, remaining: bigint): bigint {
  const t = BigInt(promptTokens + Math.min(maxTokens, p50));
  return t < remaining ? t : remaining > 0n ? remaining : 0n;
}

/** Rolling median of completion lengths per model, used once it has enough samples. */
export class CompletionStats {
  private readonly samples = new Map<string, number[]>();
  constructor(
    readonly window = 200,
    readonly minSamples = 20,
  ) {}
  add(model: string, completionTokens: number): void {
    const s = this.samples.get(model) ?? [];
    s.push(completionTokens);
    if (s.length > this.window) s.shift();
    this.samples.set(model, s);
  }
  p50(model: string, fallback: number): number {
    const s = this.samples.get(model);
    if (!s || s.length < this.minSamples) return fallback;
    const sorted = [...s].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }
}

/** At most `max` misses per channel per rolling hour count toward refunds; the rest are kept as evidence only. */
export class MissLimiter {
  private readonly events = new Map<string, number[]>();
  constructor(
    readonly max = 5,
    readonly windowMs = 3_600_000,
  ) {}
  /** True when this miss may be counted; records it if so. */
  allow(channel: string, now = Date.now()): boolean {
    const recent = (this.events.get(channel) ?? []).filter((t) => now - t < this.windowMs);
    const ok = recent.length < this.max;
    if (ok) recent.push(now);
    this.events.set(channel, recent);
    return ok;
  }
}

/** Tokens served per block over the last minute, to tell a 429 inside the block's guaranteed throughput from one above it. */
export class ThroughputTracker {
  private readonly served = new Map<string, { at: number; tokens: number }[]>();
  add(block: string, tokens: number, now = Date.now()): void {
    const s = this.prune(block, now);
    s.push({ at: now, tokens });
  }
  lastMinute(block: string, now = Date.now()): number {
    return this.prune(block, now).reduce((n, x) => n + x.tokens, 0);
  }
  withinFloor(block: string, minTpm: bigint, now = Date.now()): boolean {
    return BigInt(this.lastMinute(block, now)) < minTpm;
  }
  private prune(block: string, now: number) {
    const s = (this.served.get(block) ?? []).filter((x) => now - x.at < 60_000);
    this.served.set(block, s);
    return s;
  }
}

// ---------------------------------------------------------------- metering

export interface MeterResult {
  providerTotal: number;
  gatewayTotal: number | null;
  /** The lower of the two counts; the provider's when the gateway has no tokenizer. */
  billed: number;
  /** Provider minus gateway, tokens. */
  deviation: number | null;
  /** Deviation beyond max(1%, 32 tokens) of the gateway count, after the provider's usual bias. */
  flagged: boolean;
  baseline: number;
}

/**
 * Bills the lower of the provider's count and the gateway's own. Re-tokenized text and chat templates differ by a
 * few tokens between engines, so each provider has a bias baseline (the median of its unflagged deviations); only a
 * deviation beyond max(1%, 32 tokens) of that baseline becomes an attestation signal. Flagged samples never enter
 * the baseline, so a steady inflator cannot teach the gateway its inflation.
 */
export class Meter {
  private readonly bias = new Map<string, number[]>();
  constructor(readonly window = 100) {}

  static threshold(gatewayTotal: number): number {
    return Math.max(Math.ceil(gatewayTotal * 0.01), 32);
  }

  baseline(provider: string): number {
    const s = this.bias.get(provider);
    if (!s || s.length === 0) return 0;
    const sorted = [...s].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  meter(provider: string, providerTotal: number, gatewayTotal: number | null): MeterResult {
    if (gatewayTotal === null) return { providerTotal, gatewayTotal, billed: providerTotal, deviation: null, flagged: false, baseline: 0 };
    const deviation = providerTotal - gatewayTotal;
    const baseline = this.baseline(provider);
    const flagged = Math.abs(deviation - baseline) > Meter.threshold(gatewayTotal);
    if (!flagged) {
      const s = this.bias.get(provider) ?? [];
      s.push(deviation);
      if (s.length > this.window) s.shift();
      this.bias.set(provider, s);
    }
    return { providerTotal, gatewayTotal, billed: Math.min(providerTotal, gatewayTotal), deviation, flagged, baseline };
  }
}

// ---------------------------------------------------------------- concurrency and replay

/**
 * One request in flight per self-custody channel. Credit on such a channel is one request deep: the check that a
 * voucher covers earlier usage runs before serving, so a second concurrent request would be served on credit the
 * buyer never signed for.
 */
export class InflightLocks {
  private readonly held = new Set<string>();
  tryAcquire(channel: string): boolean {
    if (this.held.has(channel)) return false;
    this.held.add(channel);
    return true;
  }
  release(channel: string): void {
    this.held.delete(channel);
  }
  busy(channel: string): boolean {
    return this.held.has(channel);
  }
}

/** Request nonces seen within the signature freshness window; a repeat is a replay. */
export class NonceCache {
  private readonly seen = new Map<string, number>();
  constructor(readonly ttlMs: number) {}
  /** True the first time a signer uses a nonce inside the window. */
  claim(signer: string, nonce: string, now = Date.now()): boolean {
    if (this.seen.size > 10_000) this.prune(now);
    const k = `${signer}:${nonce}`;
    const exp = this.seen.get(k);
    if (exp !== undefined && exp > now) return false;
    this.seen.set(k, now + this.ttlMs);
    return true;
  }
  prune(now = Date.now()): void {
    for (const [k, exp] of this.seen) if (exp <= now) this.seen.delete(k);
  }
}

// ---------------------------------------------------------------- settlement alerts

export interface GraceState {
  windowEnd: number;
  settleGraceSecs: number;
}

/** Seconds before the grace period ends at which an unsettled voucher raises a warning: 24 h, or half of a shorter grace. */
export function graceWarningSecs(settleGraceSecs: number): number {
  return Math.min(86_400, Math.floor(settleGraceSecs / 2));
}

export type GraceStatus = "open" | "near_end" | "over";

export function graceStatus(g: GraceState, now: number): GraceStatus {
  const end = g.windowEnd + g.settleGraceSecs;
  if (now > end) return "over";
  if (now >= end - graceWarningSecs(g.settleGraceSecs)) return "near_end";
  return "open";
}
