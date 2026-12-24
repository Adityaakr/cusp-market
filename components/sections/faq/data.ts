/**
 * FAQ copy, three per column as in the template. Answers follow docs/spec.md; the mainnet answer must start
 * with "Not yet." (lib/cusp/copy.test.mts).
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
      id: "live",
      question: "Is CUSP on mainnet?",
      answer:
        "Not yet. CUSP is being built on Solana devnet with starter credits and test USDC, so nothing you spend here is real money. Mainnet waits for an external audit and the owner’s decision.",
    },
    {
      id: "solana",
      question: "What does Solana do here?",
      answer:
        "Solana holds provider identity, stake, prices, evidence roots and scores, and moves the money through the Solana Foundation’s payment channels program. It does not check what a model computed: named verifiers do that off chain and post their results as roots.",
    },
  ],
];
