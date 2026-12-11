/**
 * FAQ copy: the six questions and answers in the CUSP Framer project, verbatim,
 * three per column as in the template. Questions about the marketplace add-ons
 * live in the Open Marketplace section, the one section the template does not have.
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
      id: "miss",
      question: "What if a provider misses delivery?",
      answer:
        "At window end, undelivered claims are refunded from escrow at the clearing price, and the provider’s USDC bond pays a penalty on top. The miss is recorded in the provider’s public CUSP Score.",
    },
  ],
  [
    {
      id: "model",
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
  ],
];
