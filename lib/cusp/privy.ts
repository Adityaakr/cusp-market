/**
 * Sign-in with Privy: email code, Google or a passkey, each giving the user a Solana wallet Privy holds for them
 * (created on first sign-in). It signs in to the gateway exactly like any other Solana wallet: one signed message,
 * and the account is keyed by that address, so credits, keys and receipts work the same for both.
 *
 * Dormant until the app ID is set. The ID is public (it ships in every page), so once the owner's Privy app exists
 * it is written here; NEXT_PUBLIC_PRIVY_APP_ID overrides it for a local test. With neither, nothing about Privy
 * loads or shows. Kept free of process.env so the site Worker (lib/security/csp.ts) can read it too.
 */
export const PRIVY_APP_ID_COMMITTED = "";
/** Optional app client ID (Privy dashboard, Clients), for per-environment settings. */
export const PRIVY_CLIENT_ID_COMMITTED = "";

/** The name the embedded wallet goes by in the wallet adapter (Privy's own Standard Wallet). */
export const PRIVY_WALLET_NAME = "Privy";

export type PrivyMethod = "email" | "google" | "passkey";

export const PRIVY_METHODS: ReadonlyArray<{ id: PrivyMethod; label: string }> = [
  { id: "email", label: "Continue with email" },
  { id: "google", label: "Continue with Google" },
  { id: "passkey", label: "Continue with a passkey" },
];

/** Origins Privy's sign-in needs beyond what the site's policy already allows (connect-src takes any https). */
export const PRIVY_CSP = {
  frame: ["https://auth.privy.io", "https://verify.walletconnect.com", "https://verify.walletconnect.org", "https://challenges.cloudflare.com"],
  script: ["https://challenges.cloudflare.com"],
  img: ["https:"],
} as const;

/** What the top bar calls a Privy account: its email, or null to fall back to the short address. */
export function privyLabel(user: { email?: { address?: string | null } | null; google?: { email?: string | null } | null } | null | undefined): string | null {
  return user?.email?.address || user?.google?.email || null;
}

/** Embedded-wallet transactions go to devnet (or a local validator) only: anything else is refused before Privy sees it. */
export function onTestCluster(endpoint: string): boolean {
  return /\bdevnet\b/i.test(endpoint) || /\blocalhost\b|\b127\.0\.0\.1\b/.test(endpoint);
}

/** The one chain the embedded wallet is given an RPC for (Privy's chain id for devnet). */
export const PRIVY_CHAIN = "solana:devnet" as const;
export const PRIVY_EXPLORER = "https://explorer.solana.com?cluster=devnet";
