/**
 * Sign-in is an external Solana wallet (Phantom, Solflare, Backpack or any Wallet Standard wallet). Earlier builds
 * also offered an email sign-in that kept an embedded key in the browser; new sign-ups are closed, but a browser that
 * still holds one of those keys can open it again, so its credits stay reachable. These helpers find and name them.
 */

/** Trimmed and lower-cased, so one address always maps to one account. */
export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

const KEY_PREFIX = "cusp.account.key.";

/** localStorage key for an email account's embedded key. */
export function embeddedKeyStorageKey(email: string): string {
  return `${KEY_PREFIX}${normalizeEmail(email)}`;
}

/** localStorage key for the signed-in email, so a reload keeps the session. */
export const ACCOUNT_SESSION_KEY = "cusp.account.email";

/** The emails whose embedded keys this browser holds, from a list of localStorage keys, sorted. */
export function savedAccountEmails(storageKeys: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const k of storageKeys) {
    if (!k.startsWith(KEY_PREFIX)) continue;
    const email = k.slice(KEY_PREFIX.length);
    if (email.includes("@")) out.add(email);
  }
  return [...out].sort();
}

/** How the top bar names a signed-in account: the email for an earlier email account, a short address for wallets. */
export function accountLabel(input: { email: string | null; address: string }): string {
  if (input.email) return input.email;
  return `${input.address.slice(0, 4)}…${input.address.slice(-4)}`;
}
