/**
 * Email sign-in with Privy: a code sent to the address opens the account, and Privy holds a Solana wallet for it
 * (created on first sign-in). The gateway checks Privy's access token itself (api/src/auth/privy.ts) and keys the
 * account by that wallet's address, so credits, keys and receipts work as with any other wallet.
 *
 * The app ID is public (it ships in every page) and is the same one as PRIVY_APP_ID in api/wrangler.jsonc; the app
 * secret is a gateway Worker secret and never comes near this code. NEXT_PUBLIC_PRIVY_APP_ID overrides the ID for a
 * local test. With no ID, nothing about Privy loads or shows. Kept free of process.env so the site Worker
 * (lib/security/csp.ts) can read it too.
 */
export const PRIVY_APP_ID_COMMITTED: string = "cmy4uu2oy01c00ikzicay7g4u";
/** Optional app client ID (Privy dashboard, Clients), for per-environment settings. */
export const PRIVY_CLIENT_ID_COMMITTED: string = "";

/** The name the embedded wallet goes by in the wallet adapter (Privy's own Standard Wallet). */
export const PRIVY_WALLET_NAME = "Privy";

/** Origins Privy's sign-in needs beyond what the site's policy already allows (connect-src takes any https): the frame
 * that holds the wallet, and Cloudflare's captcha for when the Privy dashboard turns it on. */
export const PRIVY_CSP = {
  frame: ["https://auth.privy.io", "https://challenges.cloudflare.com"],
  script: ["https://challenges.cloudflare.com"],
} as const;

/** What the top bar calls a Privy account: its email, or null to fall back to the short address. */
export function privyLabel(user: { email?: { address?: string | null } | null } | null | undefined): string | null {
  return user?.email?.address || null;
}

/** Embedded-wallet transactions go to devnet (or a local validator) only: anything else is refused before Privy sees it. */
export function onTestCluster(endpoint: string): boolean {
  return /\bdevnet\b/i.test(endpoint) || /\blocalhost\b|\b127\.0\.0\.1\b/.test(endpoint);
}

/** The one chain the embedded wallet is given an RPC for (Privy's chain id for devnet). */
export const PRIVY_CHAIN = "solana:devnet" as const;
export const PRIVY_EXPLORER = "https://explorer.solana.com?cluster=devnet";
