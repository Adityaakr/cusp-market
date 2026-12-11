/**
 * FAQ copy: the six questions in the CUSP Framer project, with answers corrected to
 * what is built (nothing is on mainnet; claim transferability is open decision K7),
 * three per column as in the template. Questions about the marketplace add-ons
 * live in the Open Marketplace section, the one section the template does not have.
 */
export type FaqItem = { id: string; question: string; answer: string; defaultOpen?: boolean };

export const faqCopy = {
  eyebrow: "faq",
  titleLines: ["How a claim settles,", "and what can go wrong"],
  descriptionLines: ["The mechanism, the risks and the open questions,", "answered plainly."],
} as const;

/** Two columns, as in the template: left column first, then right. */
export const faqColumns: FaqItem[][] = [
  [
    {
      id: "claim",
      question: "What is a CUSP claim?",
      answer:
        "A prepaid right to a block of inference: a named model, a token quantity, a delivery month and a minimum throughput. In the current build each block is one SPL token series on Solana.",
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
        "A CUSP attestor spot-checks sampled responses against reference outputs. Hardware attestation is shown as the provider’s declaration until CUSP verifies quotes. Output tests alone are unreliable, so the slashable bond carries the weight.",
    },
    {
      id: "live",
      question: "Is CUSP on mainnet?",
      answer:
        "Not yet. The program, gateway and app run end to end on a local Solana validator, settling in test USDC: a provider bonds and sells a block, a buyer redeems through the gateway, and a missed delivery is slashed. Mainnet comes after an external audit.",
    },
    {
      id: "risks",
      question: "What are the open risks?",
      answer:
        "The largest is behavioural: buyers may not prepay or redeem. The legal treatment of prepaid claims, including whether they can change hands, is also open, so counsel reviews the structure. Nothing here is legal advice.",
    },
  ],
];
