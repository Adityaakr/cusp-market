/**
 * Where the app reads from. The build's gateway is NEXT_PUBLIC_CUSP_API_URL (scripts/deploy-site.sh sets the live
 * one); a person can point their own browser at another gateway, or at sample data, from Settings. The choice is
 * kept in localStorage and never leaves the browser.
 */
export const BUILD_API_URL: string = process.env.NEXT_PUBLIC_CUSP_API_URL ?? "https://api.cusp.fi";

export const API_URL_STORAGE_KEY = "cusp.api.url";

/** "sample" in storage means: read sample data even though a gateway is configured. */
export const SAMPLE = "sample";

export function readApiUrl(): string | null {
  if (typeof window === "undefined") return BUILD_API_URL || null;
  const saved = window.localStorage.getItem(API_URL_STORAGE_KEY);
  if (saved === SAMPLE) return null;
  return saved || BUILD_API_URL || null;
}

export function saveApiUrl(url: string | null): void {
  if (url === null) window.localStorage.setItem(API_URL_STORAGE_KEY, SAMPLE);
  else if (url === BUILD_API_URL) window.localStorage.removeItem(API_URL_STORAGE_KEY);
  else window.localStorage.setItem(API_URL_STORAGE_KEY, url.replace(/\/+$/, ""));
}

/** A gateway URL a person typed: http(s) only, no path beyond the origin. */
export function normalizeApiUrl(input: string): string | null {
  try {
    const u = new URL(input.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Solana explorer link for a transaction or account on the cluster the gateway runs on. */
export function explorerUrl(kind: "tx" | "address", id: string, cluster = "devnet"): string {
  // A build pointed at a local validator (scripts/dev-chain.sh): the explorer reads it through this browser.
  const rpc = process.env.NEXT_PUBLIC_SOLANA_RPC_URL;
  if (rpc?.startsWith("http://127.0.0.1") || rpc?.startsWith("http://localhost")) return `https://explorer.solana.com/${kind}/${id}?cluster=custom&customUrl=${encodeURIComponent(rpc)}`;
  return `https://explorer.solana.com/${kind}/${id}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
}

/** The install line the provider onboarding shows (docs/node is lane N2's). */
export const NODE_INSTALL = "curl -fsSL https://cusp.fi/install.sh | sh";

export const REPO_URL = "https://github.com/Adityaakr/cusp-market";
