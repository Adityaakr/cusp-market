/**
 * Site-wide CUSP copy and navigation.
 * The product is defined in docs/spec.md (an open marketplace for AI inference, devnet only). Do not add claims,
 * customers, metrics or quotes that the spec does not support; lib/cusp/copy.test.mts enforces the wording rules.
 */

export type NavLink = { label: string; href: string };

/** Section anchor ids used on the home page, in template order. */
export const sectionIds = {
  hero: "hero",
  clientLogos: "client-logos",
  problem: "problem",
  features: "features",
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

/**
 * Base URL of the CUSP gateway (`api/`), shown in docs and code samples and read by the status page.
 * Set NEXT_PUBLIC_CUSP_API_URL at build time once the devnet gateway has a public address; the default is the
 * gateway's local `wrangler dev` address, so every sample also runs against `npm --prefix api run dev:stack`.
 */
export const apiBase = (process.env.NEXT_PUBLIC_CUSP_API_URL ?? "http://localhost:8787").replace(/\/+$/, "");

export const repoUrl = "https://github.com/Adityaakr/cusp-market";

export const primaryNav: NavLink[] = [
  { label: "How it works", href: `/#${sectionIds.howItWorks}` },
  { label: "Providers", href: `/#${sectionIds.node}` },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: `/#${sectionIds.pricing}` },
  { label: "Status", href: "/status" },
];

/** Extra links shown only in the mobile drawer (as in the template). */
export const drawerExtraNav: NavLink[] = [
  { label: "Contact Us", href: "/contact-us" },
  { label: "Privacy Policy", href: "/privacy-policy" },
  { label: "Terms of Use", href: "/terms-of-service" },
];

export const primaryCta: NavLink = { label: "Open the app", href: "/app" };

/** The devnet tag on the app button in the navigation bar (its text is the tag's tooltip). */
export const devnetNotice = {
  label: "Devnet",
  text: "Test tokens only. Nothing here runs on mainnet.",
} as const;

export const brand = {
  name: "CUSP",
  tagline: "An open marketplace for AI inference",
  description:
    "CUSP is a single API for open-model inference, served by an open network of providers. Pick the price, speed and reputation you need, get a signed receipt naming which model answered, and pay per request in USDC on Solana.",
  /** Under 160 characters, for search and link previews. */
  metaDescription:
    "One API for open-model inference from an open network of providers, with signed receipts and pay-per-request USDC on Solana.",
} as const;

export const footerColumns: { label: string; links: NavLink[] }[] = [
  {
    label: "developers",
    links: [
      { label: "Quickstart", href: "/docs/quickstart" },
      { label: "Receipts", href: "/docs/receipts" },
      { label: "Status", href: "/status" },
      { label: "llms.txt", href: "/llms.txt" },
    ],
  },
  {
    label: "providers",
    links: [
      { label: "Run a node", href: "/docs/run-a-node" },
      { label: "Claim a model", href: "/docs/claim-a-model" },
      { label: "Pricing", href: `/#${sectionIds.pricing}` },
      { label: "Verification", href: `/#${sectionIds.verification}` },
    ],
  },
  {
    label: "resources",
    links: [
      { label: "Source code", href: repoUrl },
      { label: "Contact", href: "/contact-us" },
      { label: "Privacy Policy", href: "/privacy-policy" },
      { label: "Terms of Service", href: "/terms-of-service" },
    ],
  },
];
