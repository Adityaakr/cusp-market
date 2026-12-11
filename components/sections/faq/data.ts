/**
 * FAQ copy. Q1 to Q6 come from the CUSP Framer project. The other four cover
 * the add-on brief (gateway, verification and reputation, payment
 * channels, funding open-source model developers). Facts come from the CUSP
 * product doc; anything the doc does not describe as built is marked planned.
 */
export type FaqItem = { id: string; question: string; answer: string; defaultOpen?: boolean };

export const faqCopy = {
  eyebrow: "faq",
  titleLines: ["How a claim settles,", "and what is unproven"],
  descriptionLines: ["The mechanism, the risks and the open questions,", "before anything reaches mainnet."],
} as const;

/** Two columns, as in the template: left column first, then right. */
export const faqColumns: FaqItem[][] = [
  [
    {
      id: "claim",
      question: "What is a CUSP claim?",
      answer:
        "A prepaid, transferable right to a block of inference: a named model, a token quantity, a delivery month and a minimum throughput. Each block is one SPL token series on Solana.",
      defaultOpen: true,
    },
    {
      id: "leverage",
      question: "Is there leverage or margin?",
      answer:
        "No. Every claim is fully prepaid and physically settled, so there is no leverage, no margin calls and no price oracle in the settlement path.",
    },
    {
      id: "missed-delivery",
      question: "What if a provider misses delivery?",
      answer:
        "At window end, undelivered claims are refunded from escrow at the clearing price, and the provider’s USDC bond pays a penalty on top. The miss is recorded in the provider’s public CUSP Score.",
    },
    {
      id: "payment-channels",
      question: "How do frequent inference calls get paid?",
      answer:
        "Through Solana payment channels, which went live on September 3, 2026. A buyer’s agent spends claims per request, and each batch of signed delivery receipts releases escrow to the provider. One question is open: PayAI’s batch settlement preview supports USDC only, so the fallback is a CUSP gateway that burns claims against signed vouchers.",
    },
    {
      id: "gateway",
      question: "Will there be one gateway to many providers?",
      answer:
        "Planned, not live. The devnet build puts claim redemption behind an OpenAI-compatible proxy. The roadmap grows it into a shared gateway where developers choose, verify and pay inference providers through one interface, and providers join without a central listing process.",
    },
  ],
  [
    {
      id: "which-model",
      question: "How do buyers know which model served?",
      answer:
        "Random spot checks against reference outputs, plus hardware attestation where a provider offers it. Output tests alone are unreliable, so the slashable bond carries the weight.",
    },
    {
      id: "live",
      question: "Is CUSP live?",
      answer:
        "Not yet. The first build is one devnet lifecycle: a provider bonds and sells a block, a buyer redeems, a claim resells, and a missed delivery is slashed. A 30-day pilot then tests whether ten buyers will prepay.",
    },
    {
      id: "risks",
      question: "What are the open risks?",
      answer:
        "The largest is behavioural: buyers may not prepay or redeem. Legal treatment of transferable prepaid claims is also open, so counsel reviews the structure before any mainnet sale. Nothing here is legal advice.",
    },
    {
      id: "reputation",
      question: "How do verification and reputation fit together?",
      answer:
        "Verification is designed as its own system, apart from access and payment: spot checks, plus attestation where offered. Its results feed each provider’s public CUSP Score, alongside share delivered, uptime and latency. Tracking model usage per provider, so useful services earn a reputation, is planned.",
    },
    {
      id: "model-developers",
      question: "Can usage fund open-source model developers?",
      answer:
        "That is a planned add-on, not a built feature. The aim is for usage through the marketplace to give open-source model developers a route to funding their next release. No mechanism, fee share or partner is set yet.",
    },
  ],
];
