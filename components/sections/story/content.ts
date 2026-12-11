/**
 * Copy for the Client Logos, Problem And Difference, Features and Use Cases sections.
 *
 * Sources:
 * - The CUSP Framer project (A5Ly7UHgdBwJYktHJ2Xg) holds the section copy; it is reproduced here unchanged.
 * - Extra detail comes from the CUSP product doc (figures keep the source the doc gives them).
 * - Marketplace add-ons come from the product brief (the Solana Foundation's Request for Startups entry
 *   for an open marketplace for AI inference). The doc does not describe any of them as live, so each one
 *   carries a status: "Planned" when the doc's devnet scope or mechanism design covers it, "Roadmap" when
 *   only the brief describes it.
 *
 * No customers, quotes, prices or partner logos are invented here.
 */

export type PixelIconName = "1" | "2" | "3" | "4";
export type Accent = "black" | "green" | "yellow" | "violet" | "blue" | "red";
export type Status = "Planned" | "Roadmap";

/* ---------------------------------------------------------------- Client Logos */

export const clientLogos = {
  label: "Built on Solana rails and standards",
  /** Generic wordmarks drawn for the CUSP Framer project; not official brand marks. */
  logos: [
    { name: "Solana", src: "/template/client-logos/solana.svg" },
    { name: "USDC", src: "/template/client-logos/usdc.svg" },
    { name: "SPL", src: "/template/client-logos/spl.svg" },
    { name: "x402", src: "/template/client-logos/x402.svg" },
    { name: "Anchor", src: "/template/client-logos/anchor.svg" },
  ],
} as const;

/* ------------------------------------------------------- Problem And Difference */

export const problem = {
  eyebrow: "the problem",
  titleLines: ["Inference has no", "forward market"],
  description:
    "Buyers cannot lock capacity or resell what they do not use. Providers cannot raise cash against future delivery.",
  versions: [
    {
      kind: "dropped",
      title: "v1 · Prediction market credit",
      points: [
        "Needed tokenized positions on Solana, in size",
        "Jupiter’s onchain product did $6.01M in 30 days (DefiLlama)",
        "Parked as collateral class two",
      ],
    },
    {
      kind: "dropped",
      title: "v2 · Neocloud contract credit",
      points: [
        "Needed lenders and enforcement on hardware",
        "A category for teams with balance sheets",
        "Dropped for now",
      ],
    },
    {
      kind: "chosen",
      title: "v3 · A forward market for inference",
      points: [
        "Needs no lender and no balance sheet",
        "The buyer’s prepayment is the provider’s working capital",
        "Sits where users already transact",
      ],
    },
  ],
  /** The doc's three problem statements, each with one sourced figure. */
  evidenceLabel: "Where the market breaks today",
  evidence: [
    {
      who: "Providers are squeezed",
      fact: "Token prices fell about 50% in six months while B200 rents rose 27.5%. Holding gross margin takes about 2.55x more throughput.",
      source: "Citadel Securities, October 27, 2026",
    },
    {
      who: "Buyers cannot lock what they need",
      fact: "Reserved capacity is often booked six months or more ahead, and on-demand can cost two to three times as much.",
      source: "Spheron, a vendor source",
    },
    {
      who: "Buyers cannot verify what they get",
      fact: "A Stanford audit found 11 of 31 commercial Llama endpoints served outputs that differed from Meta’s reference weights.",
      source: "Gao, Liang and Guestrin, ICLR 2025",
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
  eyebrow: "the claim",
  titleLines: ["One claim, from bond", "to settlement"],
  description:
    "A prepaid, transferable right to a block of inference: a named model, a token quantity, a delivery month and a minimum throughput.",
  cards: [
    {
      icon: "1",
      accent: "black",
      title: "Bonded providers",
      text: "Providers register an endpoint and lock a USDC bond until the delivery window settles.",
      note: "The bond pays buyers if delivery is missed.",
    },
    {
      icon: "3",
      accent: "green",
      title: "Sealed auction",
      text: "Each block sells in a sealed uniform-price auction. Buyers pay USDC into escrow.",
      note: "The discount to spot is discovered, not assumed.",
    },
    {
      icon: "2",
      accent: "yellow",
      title: "Redeem per call",
      text: "Agents spend claims through a payment channel. Delivery receipts release escrow.",
      note: "Signed vouchers, claimed onchain in batches.",
    },
    {
      icon: "4",
      accent: "violet",
      title: "Resell or refund",
      text: "Unused claims resell until the window closes. Misses are refunded, plus a bond penalty.",
      note: "Non-delivery costs more than delivery.",
    },
  ] satisfies ValueCardCopy[],
  addOns: {
    eyebrow: "marketplace add-ons",
    title: "An open marketplace for inference, built around the claim",
    description:
      "Choose, verify and pay inference providers through one interface. None of this is live yet: each card says whether it is planned for the devnet build or on the roadmap.",
    cards: [
      {
        icon: "1",
        accent: "blue",
        title: "One gateway",
        text: "Choose and pay bonded providers through one OpenAI-compatible endpoint. Providers join by posting a bond, with no central listing process.",
        note: "The redemption gateway is in the devnet plan.",
        status: "Planned",
      },
      {
        icon: "3",
        accent: "green",
        title: "Proof of model",
        text: "Check which model actually handled a request: random spot checks against reference outputs, plus hardware attestation where a provider offers it.",
        note: "Output tests alone are unreliable, so the bond carries the weight.",
        status: "Planned",
      },
      {
        icon: "2",
        accent: "yellow",
        title: "Earned reputation",
        text: "CUSP Score keeps a public record per provider: share delivered, uptime, latency and spot check pass rate, with model usage tracked alongside.",
        note: "A track record cannot be backdated, so logging starts before trading.",
        status: "Planned",
      },
      {
        icon: "4",
        accent: "violet",
        title: "Channel settlement",
        text: "Frequent calls settle through Solana payment channels: signed vouchers per channel, claimed onchain in batches.",
        note: "Payment Channels went live on Solana on September 3, 2026.",
        status: "Planned",
      },
    ] satisfies ValueCardCopy[],
  },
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
  eyebrow: "use cases",
  titleLines: ["Built for both sides", "of the trade"],
  descriptionLines: [
    "Providers presell capacity, buyers lock a price below spot,",
    "and the market gets a forward price for inference.",
  ],
  items: [
    {
      number: "001",
      label: "For providers",
      title: "For providers",
      text: "Cash at sale and committed demand, with no lender. Register an endpoint, post a USDC bond and presell a block of inference: a fixed share of proceeds arrives at sale, and the rest releases from escrow as delivery receipts arrive.",
      icon: "2",
      accent: "violet",
    },
    {
      number: "002",
      label: "For buyers",
      title: "For buyers",
      text: "A price below spot, a throughput floor and an exit through resale. Each claim names a model, a token quantity, a delivery month and a minimum throughput, and unused claims trade on an order book until the delivery window closes.",
      icon: "3",
      accent: "blue",
    },
    {
      number: "003",
      label: "For the market",
      title: "For the market",
      text: "A traded forward price for inference, which no scraped index provides. CUSP Curve records clearing and resale prices by model and delivery month, built from real prepaid trades.",
      icon: "1",
      accent: "green",
    },
    {
      number: "004",
      label: "For developers",
      title: "For developers",
      text: "One interface to choose, verify and pay inference providers. Route a request to any bonded provider, check which model served it, and pay per call through a payment channel.",
      icon: "4",
      accent: "yellow",
      status: "Roadmap",
    },
    {
      number: "005",
      label: "For open-model developers",
      title: "For open-model developers",
      text: "Tracking which open-weight models are used, and how much, could give their developers a route to funding the next release.",
      icon: "2",
      accent: "red",
      status: "Roadmap",
    },
  ] satisfies UseCaseCopy[],
} as const;
