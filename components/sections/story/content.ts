/**
 * Copy for the Client Logos, Problem And Difference, Features and Use Cases sections.
 *
 * Source: docs/spec.md (CUSP v2, an open marketplace for AI inference) and the design report it was written from.
 * The layout and components are the template's; only the words changed. No customers, quotes or prices are
 * invented here. The logo strip uses official logo
 * files for identification only; none of those organisations is a partner.
 */

export type PixelIconName = "1" | "2" | "3" | "4";
export type Accent = "black" | "green" | "yellow" | "violet" | "blue" | "red";
export type Status = "Planned" | "Roadmap";

/* ---------------------------------------------------------------- Client Logos */

export type StripLogo = {
  name: string;
  src: string;
  /** Display size in px, from the file's viewBox at the height that balances the row. */
  width: number;
  height: number;
  /** The organisation sets its name as text beside the mark (Jupiter, Nous Research). */
  text?: string;
};

/**
 * Official logo files (see public/logos/SOURCES.md): inference providers serving
 * open-weight models, then the Solana stack. Identification only: none of these
 * organisations is a CUSP partner or endorser.
 */
const stripLogos: StripLogo[] = [
  { name: "Together AI", src: "/logos/together-ai.svg", width: 101, height: 22 },
  { name: "Fireworks AI", src: "/logos/fireworks-ai.svg", width: 144, height: 18 },
  { name: "DeepInfra", src: "/logos/deepinfra.svg", width: 120, height: 22 },
  { name: "Hyperbolic", src: "/logos/hyperbolic.svg", width: 125, height: 22 },
  { name: "io.net", src: "/logos/io-net.svg", width: 105, height: 15 },
  { name: "Akash Network", src: "/logos/akash.svg", width: 106, height: 22 },
  { name: "Nous Research", src: "/logos/nous-research.svg", width: 24, height: 34, text: "Nous Research" },
  { name: "Solana", src: "/logos/solana-on-light.svg", width: 114, height: 17 },
  { name: "USDC", src: "/logos/usdc.svg", width: 83, height: 24 },
  { name: "Phantom", src: "/logos/phantom.svg", width: 111, height: 22 },
  { name: "Jupiter", src: "/logos/jupiter.svg", width: 25, height: 24, text: "Jupiter" },
  { name: "Pyth Network", src: "/logos/pyth.svg", width: 86, height: 20 },
];

export const clientLogos = {
  label: "Where open-weight inference and onchain payments run today",
  logos: stripLogos,
};

/* ------------------------------------------------------- Problem And Difference */

export const problem = {
  eyebrow: "the problem",
  titleLines: ["You pay for a model.", "You can’t prove you got it."],
  description:
    "Gateways pick a provider for you and return an answer with no proof of what ran. Open networks let anyone serve and check nothing, so a smaller or cheaper model can stand in unseen. And the people who train the models earn nothing from the traffic.",
  versions: [
    {
      kind: "dropped",
      art: "blackbox",
      title: "Closed gateways",
      points: [
        "One company decides who gets listed",
        "No proof of which model, version or quantization answered",
        "Model developers see none of the revenue",
      ],
    },
    {
      kind: "dropped",
      art: "swap",
      title: "Open networks without checks",
      points: [
        "Anyone can serve, nobody checks the answers",
        "A cheaper or smaller model can swap in unseen",
        "Reputation is whatever the provider claims",
      ],
    },
    {
      kind: "chosen",
      art: "receipt",
      title: "CUSP: an open market with receipts",
      points: [
        "Providers stake and pass automated tests before serving",
        "Every answer carries a receipt signed by the node that served it",
        "Spot checks re-run answers, and failures cost reputation",
        "1% of every request goes to the model’s developers",
      ],
    },
  ],
} as const;

/* -------------------------------------------------------------------- Features */

export type ValueCardCopy = {
  icon: PixelIconName;
  accent: Accent;
  title: string;
  text: string;
  note: string;
  status?: Status;
};

export const features = {
  eyebrow: "one api",
  titleLines: ["Choose, verify and pay", "through one API"],
  description:
    "Keep the SDK you already use and change one URL. Every request is routed, receipted and paid for.",
  cards: [
    {
      icon: "1",
      accent: "black",
      title: "Choose",
      text: "Route by price, throughput, latency or score. Set a price cap and a minimum tier. Failover is automatic.",
      note: "OpenRouter’s provider fields, unchanged.",
    },
    {
      icon: "3",
      accent: "green",
      title: "Verify",
      text: "Every response carries a receipt signed by the provider: model weights, quantization, engine, seed and hashes.",
      note: "Countersigned by the gateway. Anchored hourly.",
    },
    {
      icon: "2",
      accent: "yellow",
      title: "Pay",
      text: "Pay per token in USDC. Use starter credits with an API key, or sign vouchers from your own wallet.",
      note: "Failed or empty responses cost nothing.",
    },
    {
      icon: "4",
      accent: "violet",
      title: "Rank",
      text: "Every provider earns a daily score per model from canaries, token recounts, latency and throughput.",
      note: "Wash traffic cannot raise it.",
    },
  ] satisfies ValueCardCopy[],
} as const;

/* ------------------------------------------------------------------- Use Cases */

export type UseCaseCopy = {
  number: string;
  label: string;
  title: string;
  text: string;
  icon: PixelIconName;
  accent: Accent;
  status?: Status;
};

export const useCases = {
  eyebrow: "who it is for",
  titleLines: ["One market,", "three sides"],
  descriptionLines: [
    "Developers buy inference, providers sell it,",
    "and model developers are paid for every request.",
  ],
  items: [
    {
      number: "001",
      label: "For developers",
      title: "For developers",
      text: "Use every open model through one standard chat-completions API. Keep your SDK and change the base URL. Route by price, speed or score, cap what you pay per token, and check the receipt on every response in your own code.",
      icon: "3",
      accent: "blue",
    },
    {
      number: "002",
      label: "For providers",
      title: "For providers",
      text: "Sell inference from your own hardware. One command runs cusp-node next to vLLM, SGLang, llama.cpp or Ollama. It dials out to the gateway, so you need no domain or open port. Stake, post your prices on chain, pass automated admission, and get paid after every checked response.",
      icon: "2",
      accent: "violet",
    },
    {
      number: "003",
      label: "For model developers",
      title: "For model developers",
      text: "Get paid when people use your model. 1% of every request’s spend accrues to a vault on chain, keyed by the model’s weights, from the first settled request. Claim it with a signed cusp.json in your Hugging Face repo, and add a royalty of up to 10%.",
      icon: "1",
      accent: "green",
    },
  ] satisfies UseCaseCopy[],
} as const;
