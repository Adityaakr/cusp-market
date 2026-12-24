/**
 * "What each label proves": the verification tiers from docs/spec.md section 6, shown in the template's
 * testimonial row. Each card states what the tier proves and, just as prominently, what it does not prove.
 * The other two tiers (metered, upstream-attested) are named in the header and covered in /docs/receipts.
 */
import type { PixelIconName } from "../product/PixelIcon";

export type Tier = {
  /** The tier label exactly as the API and the app show it. */
  tier: "signed" | "metered" | "audited" | "re-executed" | "upstream-attested";
  appliesTo: string;
  proves: string;
  /** Shorter wording used on tablet, where the cards are narrow. */
  tabletProves?: string;
  doesNotProve: string;
  icon: PixelIconName;
  color: string;
  /** The raised (white) card in the template's middle slot. */
  raised?: boolean;
};

export const verificationCopy = {
  eyebrow: "verification",
  titleLines: ["Every label says what", "it does not prove"],
  descriptionLines: [
    "Named verifiers check models off chain; Solana holds the evidence roots and moves the money.",
    "Metered and upstream-attested tiers are covered in the receipts docs.",
  ],
  link: { label: "How receipts work", href: "/docs/receipts" },
} as const;

export const tiers: Tier[] = [
  {
    tier: "signed",
    appliesTo: "every request",
    proves:
      "The provider claimed model M, with these exact weights, for this exact request and response, and cannot deny it later.",
    tabletProves: "The provider claimed model M for this exact request and response, and cannot deny it.",
    doesNotProve: "That M actually ran. Anyone can sign any claim.",
    icon: 3,
    color: "var(--color-green)",
  },
  {
    tier: "audited",
    appliesTo: "every listed endpoint",
    proves:
      "Canary prompts the provider cannot tell apart from real traffic matched M’s reference band over the last 7 days.",
    tabletProves: "Hidden canary prompts matched M’s reference band over the last 7 days.",
    doesNotProve: "Any single request, 8-bit quantization, or a provider that spots the canaries.",
    icon: 1,
    color: "var(--color-violet)",
    raised: true,
  },
  {
    tier: "re-executed",
    appliesTo: "self-hosted vLLM endpoints",
    proves:
      "A secret sample of about 2% of real requests, re-scored on a reference GPU, matched M’s weights under each request’s seed.",
    tabletProves: "A secret 2% sample of real requests, re-scored on a reference GPU, matched M’s weights.",
    doesNotProve: "Unsampled requests, fp8 against bf16, an 8-bit KV cache or speculative decoding.",
    icon: 2,
    color: "var(--color-blue)",
  },
];
