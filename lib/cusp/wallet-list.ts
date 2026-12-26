/**
 * The external wallets the sign-in dialog names even when they are not in this browser: logo, where to install them,
 * and the link that opens CUSP inside their phone app. Wallets the browser does have come from Wallet Standard with
 * their own name and logo, whether or not they are listed here. Logo sources: public/logos/SOURCES.md.
 */
export type KnownWallet = {
  name: string;
  logo: string;
  install: string;
  /** Opens a page in the wallet's phone app (each wallet's documented `browse` link). */
  browse?: (page: string, origin: string) => string;
};

const browse = (base: string) => (page: string, origin: string) => `${base}/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(origin)}`;

export const KNOWN_WALLETS: readonly KnownWallet[] = [
  { name: "Phantom", logo: "/logos/wallets/phantom.svg", install: "https://phantom.com/download", browse: browse("https://phantom.com/ul") },
  { name: "Solflare", logo: "/logos/wallets/solflare.svg", install: "https://www.solflare.com/download/", browse: browse("https://solflare.com/ul/v1") },
  { name: "Backpack", logo: "/logos/wallets/backpack.png", install: "https://backpack.app/download", browse: browse("https://backpack.app/ul/v1") },
  { name: "Nightly", logo: "/logos/wallets/nightly.svg", install: "https://nightly.app/download" },
];

/** The listed wallets this browser does not have, by the names of the ones it does. */
export function missingWallets(installed: readonly string[]): KnownWallet[] {
  const have = new Set(installed.map((n) => n.trim().toLowerCase()));
  return KNOWN_WALLETS.filter((w) => !have.has(w.name.toLowerCase()));
}
