"use client";

/**
 * Providers for the /app product: Solana wallets (wallet adapter; Wallet Standard wallets are detected, plus email
 * accounts with an embedded key and the local test key), toasts, the gateway client and session, and the command bar.
 */
import type { WalletError } from "@solana/wallet-adapter-base";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { MotionConfig } from "motion/react";
import { useCallback, useMemo, type ReactNode } from "react";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { ApiProvider } from "./api";
import { CommandBar } from "./CommandBar";
import { ToastProvider, useToast } from "./Toast";
import { AccountAdapter } from "./wallet/AccountAdapter";
import { LocalWalletAdapter } from "./wallet/LocalWalletAdapter";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
    <ToastProvider>
      <Wallets>
        <ApiProvider>
          {children}
          <CommandBar />
        </ApiProvider>
      </Wallets>
    </ToastProvider>
    </MotionConfig>
  );
}

/** Wallet errors (a rejected or failed request) become a toast instead of a console error. */
function Wallets({ children }: { children: ReactNode }) {
  const wallets = useMemo(() => [new AccountAdapter(), new LocalWalletAdapter()], []);
  const toast = useToast();
  const onError = useCallback(
    (e: WalletError) => {
      if (e.name === "WalletNotSelectedError") return;
      toast.push({ tone: "error", title: e.message || "The wallet reported an error" });
    },
    [toast],
  );
  return (
    <ConnectionProvider endpoint={SOLANA_RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect localStorageKey="cusp.wallet.name" onError={onError}>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
