/**
 * Verification tiers as the app shows them (docs/spec.md section 6). Every tier label in the UI comes with what it
 * does not prove; the wording follows the spec table exactly and is checked in tiers.test.mts.
 */
import type { Tier } from "./api-types";

export interface TierInfo {
  tier: Tier;
  label: string;
  /** Who gets it. */
  appliesTo: string;
  proves: string;
  doesNotProve: string;
  /** Strength order for sorting and `min_tier`: higher is stronger. */
  rank: number;
}

export const TIERS: TierInfo[] = [
  {
    tier: "signed",
    label: "Signed",
    appliesTo: "Every request",
    proves: "The provider claimed model M with manifest R for this exact request and response, and cannot deny it.",
    doesNotProve: "That M ran.",
    rank: 1,
  },
  {
    tier: "metered",
    label: "Metered",
    appliesTo: "Open-weight models with a pinned tokenizer",
    proves: "Billing matches the visible tokens, counted with M's tokenizer. The recount runs later and differences are credited back.",
    doesNotProve: "That the tokens came from M; hidden reasoning.",
    rank: 2,
  },
  {
    tier: "audited",
    label: "Audited",
    appliesTo: "Every listed endpoint",
    proves: "Canary prompts the provider cannot tell apart from real traffic matched M's reference band over the last 7 days.",
    doesNotProve: "Any single request; 8-bit quantization; a provider that spots canaries.",
    rank: 3,
  },
  {
    tier: "re-executed",
    label: "Re-executed",
    appliesTo: "Self-hosted vLLM endpoints with a calibrated band",
    proves: "A secret sample of about 2% of real requests, re-scored with Token-DiFR on a reference, matched M's weights under each request's seed.",
    doesNotProve: "Unsampled requests; fp8 against bf16; 8-bit KV cache; speculative decoding.",
    rank: 4,
  },
  {
    tier: "upstream-attested",
    label: "Upstream-attested",
    appliesTo: "Resellers of TEE upstreams (NEAR AI, Phala)",
    proves: "The upstream's attested enclave signed this request and response.",
    doesNotProve: "Model weights, unless the upstream's measurement pins them.",
    rank: 3,
  },
];

const BY_TIER = new Map(TIERS.map((t) => [t.tier, t]));

export function tierInfo(tier: string | null | undefined): TierInfo {
  return BY_TIER.get(tier as Tier) ?? TIERS[0]!;
}

/** Anchor on the tiers explainer, so every tier label can link to what it does not prove. */
export function tierHref(tier: string | null | undefined): string {
  return `/app/models#tier-${tierInfo(tier).tier}`;
}

/** Strongest first. */
export function sortTiers(tiers: Tier[]): Tier[] {
  return [...new Set(tiers)].sort((a, b) => tierInfo(b).rank - tierInfo(a).rank);
}
