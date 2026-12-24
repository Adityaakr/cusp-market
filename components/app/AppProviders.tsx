"use client";

/**
 * Providers for the /app product: Solana wallets (wallet adapter; Wallet Standard wallets are detected, plus email
 * accounts with an embedded key and the local test key), toasts, the gateway client and session, and the command bar.
 */
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { useMemo, type ReactNode } from "react";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { ApiProvider } from "./api";
import { CommandBar } from "./CommandBar";
import { ToastProvider } from "./Toast";
import { AccountAdapter } from "./wallet/AccountAdapter";
import { LocalWalletAdapter } from "./wallet/LocalWalletAdapter";

export function AppProviders({ children }: { children: ReactNode }) {
  const wallets = useMemo(() => [new AccountAdapter(), new LocalWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={SOLANA_RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect localStorageKey="cusp.wallet.name">
        <ToastProvider>
          <ApiProvider>
            {children}
            <CommandBar />
          </ApiProvider>
        </ToastProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
