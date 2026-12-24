/**
 * FAQ copy, three per column as in the template. Answers follow docs/spec.md and make no mainnet or real-money
 * claim (lib/cusp/copy.test.mts).
 */
export type FaqItem = { id: string; question: string; answer: string; defaultOpen?: boolean };

export const faqCopy = {
  eyebrow: "faq",
  titleLines: ["What CUSP checks,", "and what it cannot"],
  descriptionLines: ["Routing, receipts, payments and the open questions,", "answered plainly."],
} as const;

/** Two columns, as in the template: left column first, then right. */
export const faqColumns: FaqItem[][] = [
  [
    {
      id: "what",
      question: "What is CUSP?",
      answer:
        "One OpenAI-compatible endpoint in front of inference providers that anyone can run. You choose a provider by price, speed or reputation, get a signed receipt naming the model for every request, and pay per request in USDC. It answers the Solana Foundation’s Request for Startups for an open AI inference marketplace.",
      defaultOpen: true,
    },
    {
      id: "code",
      question: "Do I need to change my code?",
      answer:
        "No. Point the OpenAI SDK’s base URL at CUSP and use a CUSP API key. Routing preferences go in an optional provider object with OpenRouter’s field names, and the receipt arrives in a cusp field that OpenAI SDKs pass through.",
    },
    {
      id: "model",
      question: "How do I know which model served me?",
      answer:
        "Each response carries a receipt signed by the provider’s registered key, naming the model’s manifest root, quantization and engine. A signature proves the claim, not that the model ran, so CUSP also runs hidden canaries on every endpoint and re-executes a secret sample on self-hosted vLLM endpoints. Every tier label says what it does not prove.",
    },
  ],
  [
    {
      id: "provider",
      question: "How does a provider join?",
      answer:
        "Run cusp-node in front of your engine, post a stake and your prices on chain, and pass the automated admission tests. No person approves a listing. New providers start on probation, with a spend cap, until they have a track record.",
    },
    {
      id: "open-source",
      question: "Is CUSP open source?",
      answer:
        "Yes. The gateway, the provider node, the verifier, the Solana program and this site are Apache-2.0 on GitHub. Anyone can read how routing, receipts and payouts work, or run their own gateway.",
    },
    {
      id: "solana",
      question: "What does Solana do here?",
      answer:
        "Solana holds provider identity, stake, prices, evidence roots and scores, and moves the money through the Solana Foundation’s payment channels program. It does not check what a model computed: named verifiers do that off chain and post their results as roots.",
    },
  ],
];
