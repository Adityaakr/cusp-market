/**
 * CUSP fees (product doc): 5% on primary sales, paid by the provider; 1% on
 * resales, paid by the seller. Data feeds (CUSP Score and Curve) come later and
 * are not priced. The "Example" view uses the doc's worked example; its values
 * are illustrative, not quotes. Copy from the CUSP Framer project, with the resale
 * example reduced to the fee itself: no resale price above cost, no exit pitch
 * (consumption-only marketing; who may resell is open decision K7).
 * `short` strings are the tablet wording the Framer project uses to fit.
 */
import type { PixelTone } from "../market/PixelIcon";

export type Text = { full: string; short?: string };
export type FeeView = "rates" | "example";

export type FeeContent = { subtitle: Text; price: string; bullets: Text[] };

export type FeeCard = {
  title: string;
  tone: PixelTone;
  featured?: boolean;
  views: Record<FeeView, FeeContent>;
};

export const pricingCopy = {
  eyebrow: "business model",
  titleLines: ["A fee on each sale", "and each resale"],
  descriptionLines: [
    "CUSP holds no inventory and no loan book, so there is no balance sheet to fund.",
    "Providers pay on primary sales, sellers pay on resales.",
  ],
  views: [
    { id: "rates", label: "Rates" },
    { id: "example", label: "Example" },
  ] as { id: FeeView; label: string }[],
  badge: "Core fee",
  cta: { label: "Get started", href: "/contact-us" },
} as const;

export const feeCards: FeeCard[] = [
  {
    title: "Resale",
    tone: "violet",
    views: {
      rates: {
        subtitle: { full: "Paid by the seller, on resale value", short: "Paid by the seller" },
        price: "1%",
        bullets: [
          { full: "Charged on each claim resale", short: "On each claim resale" },
          { full: "For capacity a holder will not use", short: "For capacity you won’t use" },
          { full: "Open until the delivery window closes", short: "Until the window closes" },
          { full: "Who may resell is under legal review", short: "Rules under legal review" },
        ],
      },
      example: {
        subtitle: { full: "1% of a $30 resale, illustrative", short: "1% of $30, illustrative" },
        price: "$0.30",
        bullets: [
          { full: "100M tokens passed on mid-window", short: "100M tokens passed on" },
          { full: "At the $0.30 clearing price" },
          { full: "The capacity gets used, not wasted", short: "The capacity gets used" },
          { full: "Illustrative values, not quotes", short: "Illustrative, not quotes" },
        ],
      },
    },
  },
  {
    title: "Primary sale",
    tone: "green",
    featured: true,
    views: {
      rates: {
        subtitle: { full: "Paid by the provider, on sale proceeds", short: "Paid by the provider" },
        price: "5%",
        bullets: [
          { full: "Charged on each block sold at auction", short: "On each block sold" },
          { full: "One clearing price per sealed auction", short: "Sealed uniform auction" },
          { full: "No inventory and no loan book", short: "No inventory, no loans" },
          { full: "SF Compute takes about 10% (eWeek)", short: "SF Compute takes ~10%" },
        ],
      },
      example: {
        subtitle: { full: "5% of a $300 block sale, illustrative", short: "5% of $300, illustrative" },
        price: "$15",
        bullets: [
          { full: "1,000M tokens, one delivery month", short: "1,000M tokens, one month" },
          { full: "Clears at $0.30 per 1M, one price", short: "Clears at $0.30 per 1M" },
          { full: "Provider nets $285 on full delivery", short: "Provider nets $285" },
          { full: "Illustrative values, not quotes", short: "Illustrative, not quotes" },
        ],
      },
    },
  },
  {
    title: "Data feeds",
    tone: "yellow",
    views: {
      rates: {
        subtitle: { full: "Later, for routers, lenders and venues", short: "For routers and lenders" },
        price: "Later",
        bullets: [
          { full: "Score: each provider’s delivery record", short: "CUSP Score per provider" },
          { full: "Curve: prices by model and month", short: "CUSP Curve by month" },
          { full: "Built from real prepaid trades", short: "From real prepaid trades" },
          { full: "Not priced yet" },
        ],
      },
      example: {
        subtitle: { full: "Later, for routers, lenders and venues", short: "For routers and lenders" },
        price: "Later",
        bullets: [
          { full: "Score: share delivered and uptime", short: "Score: delivery, uptime" },
          { full: "Score: latency and spot checks", short: "Score: spot check results" },
          { full: "Curve: clearing prices by month", short: "Curve: clearing prices" },
          { full: "Not priced yet" },
        ],
      },
    },
  },
];
