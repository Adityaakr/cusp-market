/**
 * FAQ copy, four per column (the template has three; the layout takes any count). Answers follow docs/spec.md and make no mainnet or real-money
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
        "One standard chat-completions endpoint in front of inference providers that anyone can run. You choose a provider by price, speed or reputation, get a signed receipt naming the model for every request, and pay per request in USDC. It answers the Solana Foundation’s Request for Startups for an open AI inference marketplace.",
      defaultOpen: true,
    },
    {
      id: "code",
      question: "Do I need to change my code?",
      answer:
        "No. CUSP is a drop-in: point the SDK, framework or agent you already use at CUSP’s base URL and use a CUSP API key. Routing preferences go in an optional provider object with OpenRouter’s field names, and the receipt arrives in a cusp field that standard SDKs pass through.",
    },
    {
      id: "model",
      question: "What does a receipt prove?",
      answer:
        "Each response carries a receipt signed by the provider’s node, naming the model’s manifest root, quantization and engine. A signature proves the claim, not that the model ran. So CUSP’s verifier also sends nodes ordinary-looking test prompts, compares the answers with the real model’s and publishes the results. Not every node has been tested yet, and re-running a sample of real requests is still to come. No check covers every single request.",
    },
    {
      id: "open",
      question: "Why an open marketplace?",
      answer:
        "Closed gateways pick their providers and do not show who served you. On CUSP anyone can serve after automated admission tests, prices are public on chain, and every answer names its provider. The code for the gateway, node, verifier, Solana program and this site is public, so anyone can read how routing and payouts work.",
    },
  ],
  [
    {
      id: "provider",
      question: "How do providers join and get paid?",
      answer:
        "Run cusp-node in front of your engine, post a 10 USDC stake and your prices on chain, and pass the admission tests. No person approves a listing. After every response that passes the checks, the gateway signs your next payment voucher for usage times your price, and you settle it on chain whenever you like.",
    },
    {
      id: "developers",
      question: "How are model developers paid?",
      answer:
        "1% of every request served on a model goes to that model’s developer vault on Solana, paid on top of the provider’s price. The developer claims it by committing a cusp.json file to the model’s Hugging Face repo, and may add a royalty of up to 10%.",
    },
    {
      id: "cost",
      question: "What does a request cost?",
      answer:
        "The provider’s own price per token, plus 2% for CUSP and 1% for the model developer. New accounts start with credits. A failed or empty completion costs nothing, and CUSP holds only the worst case of a request until its receipt arrives.",
    },
    {
      id: "solana",
      question: "Why Solana?",
      answer:
        "Payments per request need fees far below a cent and settlement in seconds. Solana holds provider identity, stake, prices, evidence roots and scores, and moves USDC through the Solana Foundation’s audited payment channels program. It does not check what a model computed: named verifiers do that off chain and post their results as roots.",
    },
  ],
];
