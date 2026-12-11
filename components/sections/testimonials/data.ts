/**
 * "Who is asking": three published asks for this kind of instrument, paraphrased.
 * Copy from the CUSP Framer project; sources and dates from the CUSP product doc.
 * None of these organisations is a CUSP customer or endorser, and these are not quotes.
 * Each card shows the organisation's official mark (public/logos/SOURCES.md) to attribute
 * the published ask; it does not imply a partnership.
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
  /** Official mark of the organisation, drawn in the 40px author tile. */
  logo: { src: string; width: number; height: number };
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
    logo: { src: "/logos/multicoin-capital.svg", width: 26, height: 22 },
  },
  {
    date: "Nov 9, 2026",
    isoDate: "2026-11-09",
    text: "Listed an open marketplace for AI inference, with provider reputation and proof of which model served a request.",
    tabletText: "Listed an open AI inference marketplace with payment channels, provider reputation and model proofs.",
    org: "Solana Foundation",
    source: "Jacob Creech, Request for Startups",
    logo: { src: "/logos/solana-foundation.svg", width: 24, height: 21 },
    raised: true,
  },
  {
    date: "Jul 13, 2026",
    isoDate: "2026-07-13",
    text: "Asked for an instrument that pairs a fixed term and compute denomination with transferability.",
    org: "Galaxy Research",
    source: "Lucas Tcheyan, published research",
    logo: { src: "/logos/galaxy.svg", width: 22, height: 22 },
  },
];
