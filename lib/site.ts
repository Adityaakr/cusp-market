/**
 * Site-wide CUSP copy and navigation.
 * Copy is taken from the CUSP product doc and the CUSP Framer project
 * (A5Ly7UHgdBwJYktHJ2Xg). Do not add claims, customers, metrics or quotes
 * that are not in the product doc.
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
  testimonials: "testimonials",
  pricing: "pricing",
  faq: "faq",
  finalCta: "final-cta",
} as const;

export const primaryNav: NavLink[] = [
  { label: "Mechanism", href: `/#${sectionIds.features}` },
  { label: "Use Cases", href: `/#${sectionIds.useCases}` },
  { label: "Examples", href: `/#${sectionIds.examples}` },
  { label: "Fees", href: `/#${sectionIds.pricing}` },
  { label: "Contact Us", href: "/contact-us" },
];

/** Extra links shown only in the mobile drawer (as in the template). */
export const drawerExtraNav: NavLink[] = [
  { label: "Privacy Policy", href: "/privacy-policy" },
  { label: "Terms of Use", href: "/terms-of-service" },
];

export const primaryCta: NavLink = { label: "Join the pilot", href: "/contact-us" };

export const brand = {
  name: "CUSP",
  tagline: "The forward market for inference on Solana",
  description:
    "CUSP is a forward market for inference on Solana. Bonded providers presell capacity as claim tokens, and buyers redeem them or resell what they do not use.",
} as const;

export const footerColumns: { label: string; links: NavLink[] }[] = [
  {
    label: "resources",
    links: [
      { label: "Privacy Policy", href: "/privacy-policy" },
      { label: "Terms of Service", href: "/terms-of-service" },
      { label: "404 page", href: "/404" },
    ],
  },
  {
    label: "navigation",
    links: [
      { label: "Mechanism", href: `/#${sectionIds.features}` },
      { label: "Use Cases", href: `/#${sectionIds.useCases}` },
      { label: "Examples", href: `/#${sectionIds.examples}` },
      { label: "Fees", href: `/#${sectionIds.pricing}` },
    ],
  },
  {
    label: "start here",
    links: [
      { label: "The problem", href: `/#${sectionIds.problem}` },
      { label: "The claim", href: `/#${sectionIds.features}` },
      { label: "Join the pilot", href: "/contact-us" },
    ],
  },
];
