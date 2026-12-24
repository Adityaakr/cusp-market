/**
 * Site-wide CUSP copy and navigation.
 * The product is defined in docs/spec.md (an open marketplace for AI inference). Do not add claims,
 * customers, metrics or quotes that the spec does not support; lib/cusp/copy.test.mts enforces the wording rules.
 */

export type NavLink = { label: string; href: string };

/** Section anchor ids used on the home page, in template order. */
export const sectionIds = {
  hero: "hero",
  clientLogos: "client-logos",
  problem: "problem",
  features: "features",
  agents: "agents",
  useCases: "use-cases",
  howItWorks: "how-it-works",
  results: "results",
  examples: "examples",
  integrations: "integrations",
  node: "run-a-node",
  verification: "verification",
  pricing: "pricing",
  faq: "faq",
  finalCta: "final-cta",
} as const;

/** Public address of this site, for absolute OpenGraph URLs. Set NEXT_PUBLIC_SITE_URL at build time when deploying. */
export const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

/**
 * Base URL of the CUSP gateway (`api/`), shown in docs and code samples and read by the status page.
 * The default is the live devnet gateway; set NEXT_PUBLIC_CUSP_API_URL at build time to point the site at another
 * one (for example `http://localhost:8787` from `npm --prefix api run dev:stack`).
 */
export const apiBase = (process.env.NEXT_PUBLIC_CUSP_API_URL ?? "https://api.cusp.fi").replace(/\/+$/, "");

export const repoUrl = "https://github.com/Adityaakr/cusp-market";

export const primaryNav: NavLink[] = [
  { label: "How it works", href: `/#${sectionIds.howItWorks}` },
  { label: "Agents", href: `/#${sectionIds.agents}` },
  { label: "Providers", href: "/providers" },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: `/#${sectionIds.pricing}` },
  { label: "Status", href: "/status" },
];

/** Extra links shown only in the mobile drawer (as in the template). */
export const drawerExtraNav: NavLink[] = [
  { label: "Privacy Policy", href: "/privacy-policy" },
  { label: "Terms of Use", href: "/terms-of-service" },
];

export const primaryCta: NavLink = { label: "Open the app", href: "/app" };

/** The highlighted header cell beside the app CTA: straight to the agents hub (nav "Agents" is the home section). */
export const agentsCta: NavLink = { label: "For agents", href: "/agents" };

export const brand = {
  name: "CUSP",
  /** The owner's wording. "and private" joins it only once a confidential tier runs. */
  tagline: "The open market for verifiable AI inference on Solana",
  /** Under the hero headline. "Verified", "staked" and "rated" stay out until they hold for every provider that serves:
   *  what routing weighs today is price and the speed measured on real requests (api/src/routing/route.ts). */
  description:
    "CUSP is one API to the world of open models, served by an open network of providers who set their own prices and earn traffic on cost and measured speed. Each request is paid in USDC on Solana and recorded in a signed receipt that is anchored on chain.",
  /** Footer line: the brand line reworded so the page does not repeat the hero verbatim. */
  footerLine:
    "Open-model inference from an open network of providers, behind one API. Every answer comes with a signed receipt, and every request settles in USDC on Solana.",
  /** Under 160 characters, for search and link previews. */
  metaDescription:
    "Every answer signed by its provider and anchored on Solana. One API for open models, paid per request in USDC.",
} as const;

export const footerColumns: { label: string; links: NavLink[] }[] = [
  {
    label: "developers",
    links: [
      { label: "Quickstart", href: "/docs/quickstart" },
      { label: "Models and prices", href: "/docs/models" },
      { label: "API reference", href: "/docs/api" },
      { label: "Receipts", href: "/docs/receipts" },
      { label: "For agents", href: "/agents" },
      { label: "Status", href: "/status" },
      { label: "llms.txt", href: "/llms.txt" },
    ],
  },
  {
    label: "providers",
    links: [
      { label: "Run a node", href: "/providers" },
      { label: "Setup guide", href: "/docs/run-a-node" },
      { label: "Claim a model", href: "/docs/claim-a-model" },
      { label: "Pricing", href: `/#${sectionIds.pricing}` },
      { label: "How verification works", href: "/verification" },
    ],
  },
  {
    label: "resources",
    links: [
      { label: "Source code", href: repoUrl },
      { label: "Privacy Policy", href: "/privacy-policy" },
      { label: "Terms of Service", href: "/terms-of-service" },
    ],
  },
];
