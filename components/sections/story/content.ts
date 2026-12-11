/**
 * Copy for the Client Logos, Problem And Difference, Features and Use Cases sections.
 *
 * Sources:
 * - The CUSP Framer project (A5Ly7UHgdBwJYktHJ2Xg) holds the section copy; it is reproduced here unchanged.
 * - Extra detail comes from the CUSP product doc (figures keep the source the doc gives them).
 * - The marketplace add-ons from the product brief live in the Open Marketplace section
 *   (components/sections/OpenMarketplace.tsx), the one section the template does not have.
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
  ] satisfies UseCaseCopy[],
} as const;
