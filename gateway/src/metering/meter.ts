/**
 * Reconcile a provider's reported usage with the gateway's own count, and decide what to bill.
 *
 * The provider streams the tokens, so it sees the true count; the gateway can only re-tokenize what it received.
 * E3 measured the gap on a real engine: the gateway's count equals the provider's, or is one lower when generation
 * ends on the end-of-turn token the response text does not carry. So:
 * - completion: bill min(provider, gateway + allowance), allowance = 1 per finished generation (0 when cut at
 *   `max_tokens`, where no end token is emitted);
 * - prompt: bill min(provider, gateway + promptSlack); the gateway renders the same pinned chat template, so the
 *   slack covers only engine-specific framing and defaults to 0;
 * - cached prompt tokens: the provider's figure is not used at all. The gateway counts the cacheable prefix itself
 *   (see PrefixCache) and bills that many at the cache rate, because under-reporting cache hits overcharges the buyer
 *   by the input/cache price ratio (up to 50x at some providers, SUP 3.6).
 * A provider count above the gateway's by more than max(1%, 32 tokens) is flagged as inflation (ARC's M0 gate).
 */

export interface ProviderUsage {
  prompt: number;
  completion: number;
  /** What the provider says it served from cache; recorded, never billed on. */
  cachedPrompt?: number;
}

export interface GatewayCount {
  prompt: number;
  completion: number;
  /** The gateway's own cacheable-prefix count for this request. */
  cachedPrompt: number;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | string;

export interface MeterPolicy {
  /** Extra prompt tokens accepted for engine framing; 0 when the gateway renders the same pinned template. */
  promptSlack: number;
  /** Inflation flag threshold: provider − gateway above max(relative × gateway, absolute). */
  inflationRelative: number;
  inflationAbsolute: number;
}

export const DEFAULT_METER_POLICY: MeterPolicy = { promptSlack: 0, inflationRelative: 0.01, inflationAbsolute: 32 };

export type MeterFlag = "prompt_inflated" | "completion_inflated" | "provider_under_reports" | "cache_mismatch";

export interface Metered {
  billed: { prompt: number; cachedPrompt: number; uncachedPrompt: number; completion: number };
  flags: MeterFlag[];
  /** Tokens the provider claimed beyond what is billed, per meter. */
  disallowed: { prompt: number; completion: number };
}

const inflated = (provider: number, gateway: number, p: MeterPolicy) => provider - gateway > Math.max(p.inflationRelative * gateway, p.inflationAbsolute);

export function meter(provider: ProviderUsage, gateway: GatewayCount, finish: FinishReason, policy: MeterPolicy = DEFAULT_METER_POLICY): Metered {
  for (const [who, usage] of [["provider", provider], ["gateway", gateway]] as const) {
    for (const [k, v] of Object.entries(usage)) {
      if (v !== undefined && (!Number.isInteger(v) || v < 0)) throw new Error(`${who} usage ${k} must be a non-negative integer, got ${v}`);
    }
  }
  const flags: MeterFlag[] = [];
  const endToken = finish === "length" ? 0 : 1;
  const prompt = Math.min(provider.prompt, gateway.prompt + policy.promptSlack);
  const completion = Math.min(provider.completion, gateway.completion + endToken);
  if (inflated(provider.prompt, gateway.prompt, policy)) flags.push("prompt_inflated");
  if (inflated(provider.completion, gateway.completion, policy)) flags.push("completion_inflated");
  if (provider.completion < gateway.completion || provider.prompt < gateway.prompt) flags.push("provider_under_reports");
  const cached = Math.min(gateway.cachedPrompt, prompt);
  if (provider.cachedPrompt !== undefined && provider.cachedPrompt !== gateway.cachedPrompt) flags.push("cache_mismatch");
  return {
    billed: { prompt, cachedPrompt: cached, uncachedPrompt: prompt - cached, completion },
    flags,
    disallowed: { prompt: provider.prompt - prompt, completion: provider.completion - completion },
  };
}

export interface Prices {
  /** Micro-USDC per 1M tokens for each meter. */
  inputPerM: bigint;
  cachedInputPerM: bigint;
  outputPerM: bigint;
}

/** Charge in micro-USDC, rounded up once over the sum (not per meter). */
export function charge(m: Metered, p: Prices): bigint {
  const num = BigInt(m.billed.uncachedPrompt) * p.inputPerM + BigInt(m.billed.cachedPrompt) * p.cachedInputPerM + BigInt(m.billed.completion) * p.outputPerM;
  return (num + 999_999n) / 1_000_000n;
}
