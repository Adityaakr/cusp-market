"use client";

/**
 * Providers for the /app product: Solana wallets (wallet adapter: the ones built into CUSP, the Wallet Standard ones the
 * browser has, the embedded wallet of an email sign-in, and the browser-held keys of earlier accounts so they
 * reconnect), toasts, the gateway client and session, the approval dialog and the command bar.
 */
import type { WalletError } from "@solana/wallet-adapter-base";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { MotionConfig } from "motion/react";
import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { ApiProvider } from "./api";
import { CommandBar } from "./CommandBar";
import { PrivyHost, usePrivyBridge, WALLET_NAME_KEY } from "./privy/PrivyHost";
import { ToastProvider, useToast } from "./Toast";
import { AccountAdapter } from "./wallet/AccountAdapter";
import { BrowserWalletAdapter, PasskeyWalletAdapter } from "./wallet/BuiltInWallet";
import { LocalWalletAdapter } from "./wallet/LocalWalletAdapter";
import { WalletApproval } from "./wallet/WalletApproval";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
    <ToastProvider>
      <PrivyHost>
        <Wallets>
          <ApiProvider>
            {children}
            <CommandBar />
          </ApiProvider>
        </Wallets>
      </PrivyHost>
    </ToastProvider>
    </MotionConfig>
  );
}

/** Wallet errors (a rejected or failed request) become a toast instead of a console error. */
function Wallets({ children }: { children: ReactNode }) {
  const base = useMemo(() => [new PasskeyWalletAdapter(), new BrowserWalletAdapter(), new AccountAdapter(), new LocalWalletAdapter()], []);
  const privy = usePrivyBridge();
  const embedded = privy?.adapter ?? null;
  const wallets = useMemo(() => (embedded ? [...base, embedded] : base), [base, embedded]);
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
      <WalletProvider wallets={wallets} autoConnect localStorageKey={WALLET_NAME_KEY} onError={onError}>
        <SelectEmbeddedWallet />
        <WalletApproval />
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}

/** After a Privy sign-in, select the embedded wallet as soon as it exists; connecting then signs in to the gateway. */
function SelectEmbeddedWallet() {
  const privy = usePrivyBridge();
  const { select } = useWallet();
  const name = privy?.adapter?.name;
  const pending = !!privy?.pendingSelect;
  const clear = privy?.clearPending;
  useEffect(() => {
    if (!pending || !name || !clear) return;
    select(name);
    clear();
  }, [pending, name, clear, select]);
  return null;
}
