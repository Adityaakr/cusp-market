"use client";

/**
 * Providers for the /app product: Solana connection and wallets (wallet
 * adapter, local validator endpoint), the CUSP client, and toasts.
 */
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { useMemo, type ReactNode } from "react";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { CuspProvider } from "./cusp";
import { ToastProvider } from "./Toast";
import { AccountAdapter } from "./wallet/AccountAdapter";
import { LocalWalletAdapter } from "./wallet/LocalWalletAdapter";

export function AppProviders({ children }: { children: ReactNode }) {
  // Email accounts (embedded key) come first. Wallet Standard wallets (Phantom, Backpack, Solflare…) are
  // detected automatically; the local test wallet is always offered so the app works without an extension.
  const wallets = useMemo(() => [new AccountAdapter(), new LocalWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={SOLANA_RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect localStorageKey="cusp.wallet.name">
        <CuspProvider>
          <ToastProvider>{children}</ToastProvider>
        </CuspProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
