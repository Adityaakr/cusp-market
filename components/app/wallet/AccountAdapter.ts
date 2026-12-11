/**
 * "CUSP account": the embedded Solana key behind an email sign-in, exposed through the wallet adapter so every
 * screen signs the same way whichever way the user signed in. In this build the key lives in this browser's
 * storage, one per email (see lib/cusp/account.ts for what that does and does not prove). An account vendor
 * replaces this adapter when decision K9 is made.
 */
import type { WalletName } from "@solana/wallet-adapter-base";
import { ACCOUNT_SESSION_KEY, embeddedKeyStorageKey, normalizeEmail } from "@/lib/cusp/account";
import { LocalWalletAdapter } from "./LocalWalletAdapter";

export const AccountWalletName = "CUSP account" as WalletName<"CUSP account">;

const ICON =
  "data:image/svg+xml;base64," +
  (typeof btoa === "function"
    ? btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="16" fill="#181818"/><circle cx="16" cy="13" r="4.5" fill="none" stroke="#fff" stroke-width="2"/><path d="M8.5 24.5c1.6-3.4 4.3-5 7.5-5s5.9 1.6 7.5 5" fill="none" stroke="#fff" stroke-width="2"/></svg>',
      )
    : "");

export class AccountAdapter extends LocalWalletAdapter {
  name: WalletName = AccountWalletName;
  icon: string = ICON;

  /** The signed-in email, or null. Read on connect from the session saved by `setEmail`. */
  get email(): string | null {
    if (typeof window === "undefined") return null;
    return window.localStorage.getItem(ACCOUNT_SESSION_KEY);
  }

  /** Chooses the account the next connect opens. */
  setEmail(email: string) {
    window.localStorage.setItem(ACCOUNT_SESSION_KEY, normalizeEmail(email));
  }

  protected storageKey(): string {
    const email = this.email;
    if (!email) throw new Error("Enter an email to sign in.");
    return embeddedKeyStorageKey(email);
  }

  async disconnect(): Promise<void> {
    if (typeof window !== "undefined") window.localStorage.removeItem(ACCOUNT_SESSION_KEY);
    await super.disconnect();
  }
}
