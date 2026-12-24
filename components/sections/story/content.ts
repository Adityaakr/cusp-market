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
  { name: "Solana", src: "/logos/solana.svg", width: 114, height: 17 },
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
  titleLines: ["You cannot see who", "served your request"],
  description:
    "Gateways pick a provider for you and never show which model answered. Providers wait to be listed, and the developers of open models see none of the spend.",
  versions: [
    {
      kind: "dropped",
      title: "Closed gateways",
      points: [
        "A central team decides which providers get listed",
        "No record of which model or quantization served",
        "Open model developers earn nothing from the traffic",
      ],
    },
    {
      kind: "dropped",
      title: "Open networks with no checks",
      points: [
        "Anyone can join, but nothing checks what they serve",
        "A cheaper model or quantization goes unseen",
        "Reputation is self-reported, or missing",
      ],
    },
    {
      kind: "chosen",
      title: "An open marketplace with receipts",
      points: [
        "Providers join by stake and automated admission tests",
        "Every request carries a signed receipt naming the model",
        "1% of spend goes to the model’s developers",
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
  eyebrow: "one interface",
  titleLines: ["Choose, check and pay", "through one endpoint"],
  description:
    "An OpenAI-compatible API with a provider routing object, a signed receipt on every response, and per-request USDC payments over Solana payment channels.",
  cards: [
    {
      icon: "1",
      accent: "black",
      title: "Choose",
      text: "Pick a provider for any model by price, throughput, latency or score, with fallbacks when one fails.",
      note: "OpenRouter’s routing fields, plus a minimum tier.",
    },
    {
      icon: "3",
      accent: "green",
      title: "Check",
      text: "Each response carries a receipt signed by the provider: model weights, quantization, engine, seed and hashes.",
      note: "Countersigned by the gateway, anchored hourly.",
    },
    {
      icon: "2",
      accent: "yellow",
      title: "Pay",
      text: "Spend starter test credits with an API key, or sign cumulative vouchers on a Solana payment channel.",
      note: "A failed or empty completion costs nothing.",
    },
    {
      icon: "4",
      accent: "violet",
      title: "Rank",
      text: "A daily score per provider and model, from canaries, token recounts, latency and throughput.",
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
  titleLines: ["Built for every side", "of inference"],
  descriptionLines: [
    "Developers call one endpoint, providers run a node,",
    "and the developers of open models get paid by usage.",
  ],
  items: [
    {
      number: "001",
      label: "For developers",
      title: "For developers",
      text: "One OpenAI-compatible endpoint for open models. Change the base URL and keep your SDK. Route by price, speed or score, cap what you pay per token, and check the receipt on every response in your own code.",
      icon: "3",
      accent: "blue",
    },
    {
      number: "002",
      label: "For providers",
      title: "For providers",
      text: "Run cusp-node in front of vLLM, SGLang, llama.cpp or Ollama. It dials out to the gateway, so you need no domain or open port. Post a stake and your prices on chain, pass the automated admission tests, and get paid after every checked response.",
      icon: "2",
      accent: "violet",
    },
    {
      number: "003",
      label: "For model developers",
      title: "For model developers",
      text: "1% of every request on an open model accrues to that model’s vault on chain, keyed by its weights, from the first settled use. Commit a signed cusp.json to the Hugging Face repo to claim it, and set an optional royalty of up to 10%.",
      icon: "1",
      accent: "green",
    },
  ] satisfies UseCaseCopy[],
} as const;
