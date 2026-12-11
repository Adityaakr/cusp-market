/**
 * Sign-in accounts: email first, a Solana wallet second (market research S13). An email account gets an
 * embedded Solana key the user never has to manage; the word "wallet" only matters when they withdraw.
 *
 * The seam: `AccountBackend` is what an account vendor implements. This build ships `browser`, which keeps the
 * embedded key in this browser's storage and sends nothing anywhere: no email leaves the page and no code is
 * checked, so it proves nothing about who you are. The vendor and custody model (Privy, Turnkey, a CUSP-run
 * signer, card funding) is decision K9; it replaces `browser` without touching the screens.
 */
export type AccountBackendId = "browser";

export type AccountBackend = {
  id: AccountBackendId;
  /** Shown under the email field, so the user knows exactly what signing in does in this build. */
  disclosure: string;
  /** Whether the backend proves the user controls the email (a one-time code or link). */
  verifiesEmail: boolean;
};

export const BROWSER_BACKEND: AccountBackend = {
  id: "browser",
  disclosure:
    "This build keeps your account key in this browser. No email is sent and none is verified. Production sign-in with an email code, Google or a passkey comes with the account provider.",
  verifiesEmail: false,
};

/** The backend this build uses. */
export const ACCOUNT_BACKEND: AccountBackend = BROWSER_BACKEND;

/** Trimmed and lower-cased, so one address always maps to one account. */
export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

/** A deliberately plain check: one @, something before it, a dot in the domain, no spaces. */
export function isValidEmail(input: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(input));
}

/** localStorage key for an email account's embedded key. */
export function embeddedKeyStorageKey(email: string): string {
  return `cusp.account.key.${normalizeEmail(email)}`;
}

/** localStorage key for the signed-in email, so a reload keeps the session. */
export const ACCOUNT_SESSION_KEY = "cusp.account.email";

/** How the top bar names a signed-in account: the email for email accounts, a short address for wallets. */
export function accountLabel(input: { email: string | null; address: string }): string {
  if (input.email) return input.email;
  return `${input.address.slice(0, 4)}…${input.address.slice(-4)}`;
}
