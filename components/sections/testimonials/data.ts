/**
 * "Who is asking": three published asks for this kind of instrument, paraphrased.
 * Copy from the CUSP Framer project; sources and dates from the CUSP product doc.
 * None of these organisations is a CUSP customer or endorser, and these are not quotes.
 */
export type Ask = {
  date: string;
  /** ISO date for <time>. */
  isoDate: string;
  text: string;
  /** Shorter wording used on tablet, where the cards are narrow. */
  tabletText?: string;
  org: string;
  source: string;
  monogram: string;
  /** The raised (white) card in the template's middle slot. */
  raised?: boolean;
};

export const whoIsAsking = {
  eyebrow: "who is asking",
  titleLines: ["Three published asks", "for this instrument"],
  descriptionLines: [
    "A venture fund, a research desk and the Solana Foundation have each asked for it in writing.",
    "Paraphrased from their published work. None of them is a CUSP customer or endorser.",
  ],
} as const;

export const asks: Ask[] = [
  {
    date: "Oct 8, 2026",
    isoDate: "2026-10-08",
    text: "Asked for transferable capacity receipts and forwards that start with physical delivery, plus a verification layer.",
    org: "Multicoin Capital",
    source: "Shayon Sengupta, published thesis",
    monogram: "MC",
  },
  {
    date: "Nov 9, 2026",
    isoDate: "2026-11-09",
    text: "Listed an open marketplace for AI inference, with provider reputation and proof of which model served a request.",
    tabletText: "Listed an open AI inference marketplace with payment channels, provider reputation and model proofs.",
    org: "Solana Foundation",
    source: "Jacob Creech, Request for Startups",
    monogram: "SF",
    raised: true,
  },
  {
    date: "Jul 13, 2026",
    isoDate: "2026-07-13",
    text: "Asked for an instrument that pairs a fixed term and compute denomination with transferability.",
    org: "Galaxy Research",
    source: "Lucas Tcheyan, published research",
    monogram: "GR",
  },
];
