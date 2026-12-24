"use client";

/**
 * Privy itself, loaded on demand by PrivyHost. Sign-in methods: email code, Google, passkey. A Solana wallet is made
 * for every user who has none, and it signs without a Privy pop-up: the app's own screens already ask before any
 * transfer (Top up has its own confirm), and the sign-in message proves the address, as with any wallet.
 */
import { PrivyProvider, useLogin, usePrivy, type PrivyClientConfig } from "@privy-io/react-auth";
import { useStandardWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { WalletSendTransactionError, type SendTransactionOptions } from "@solana/wallet-adapter-base";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import type { Connection, Transaction, TransactionSignature, VersionedTransaction } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { PRIVY_CHAIN, PRIVY_EXPLORER, onTestCluster, privyLabel, type PrivyMethod } from "@/lib/cusp/privy";
import type { PrivyBridge } from "./PrivyHost";

type StdWallet = ConstructorParameters<typeof StandardWalletAdapter>[0]["wallet"];

/** The embedded wallet as a wallet adapter, refusing any send that is not on the test network. */
class EmbeddedWalletAdapter extends StandardWalletAdapter {
  async sendTransaction<T extends Transaction | VersionedTransaction>(
    transaction: T,
    connection: Connection,
    options?: SendTransactionOptions,
  ): Promise<TransactionSignature> {
    if (!onTestCluster(connection.rpcEndpoint)) throw new WalletSendTransactionError("This wallet cannot send on this network.");
    return super.sendTransaction(transaction, connection, options);
  }
}

const CONFIG: PrivyClientConfig = {
  loginMethods: ["email", "google", "passkey"],
  appearance: { theme: "light", accentColor: "#181818", walletChainType: "solana-only", landingHeader: "Sign in to CUSP", showWalletLoginFirst: false },
  embeddedWallets: {
    ethereum: { createOnLogin: "off" },
    solana: { createOnLogin: "users-without-wallets" },
    showWalletUIs: false,
  },
  // One chain is configured (lib/cusp/privy.ts), so the embedded wallet has no other to send on.
  solana: onTestCluster(SOLANA_RPC_URL)
    ? {
        rpcs: {
          [PRIVY_CHAIN]: {
            rpc: createSolanaRpc(SOLANA_RPC_URL),
            rpcSubscriptions: createSolanaRpcSubscriptions(SOLANA_RPC_URL.replace(/^http/, "ws")),
            blockExplorerUrl: PRIVY_EXPLORER,
          },
        },
      }
    : undefined,
};

export default function PrivyAgent({ appId, clientId, onChange }: { appId: string; clientId: string; onChange: (b: PrivyBridge | null) => void }) {
  return (
    <PrivyProvider appId={appId} clientId={clientId || undefined} config={CONFIG}>
      <Sync onChange={onChange} />
    </PrivyProvider>
  );
}

function Sync({ onChange }: { onChange: (b: PrivyBridge | null) => void }) {
  const { ready, authenticated, user, logout } = usePrivy();
  const { wallets } = useStandardWallets();
  const [pending, setPending] = useState(false);
  const { login } = useLogin({ onComplete: () => setPending(true) });

  // Privy's functions change identity between renders; the bridge reads the latest through refs so it only changes
  // when a value the app shows does (a new bridge re-renders the app, which must not loop back here).
  const fns = useRef({ login, logout });
  fns.current = { login, logout };
  const start = useCallback((method: PrivyMethod) => fns.current.login({ loginMethods: [method] }), []);
  const end = useCallback(async () => {
    setPending(false);
    await fns.current.logout();
  }, []);
  const clearPending = useCallback(() => setPending(false), []);

  const embedded = wallets.find((w) => "isPrivyWallet" in w && (w as { isPrivyWallet?: boolean }).isPrivyWallet) as StdWallet | undefined;
  const adapter = useMemo(() => (embedded ? new EmbeddedWalletAdapter({ wallet: embedded }) : null), [embedded]);
  const address = embedded?.accounts[0]?.address ?? null;
  const label = privyLabel(user as Parameters<typeof privyLabel>[0]);
  const live = authenticated && !!address ? adapter : null;

  useEffect(() => {
    onChange({ ready, adapter: live, label, login: start, logout: end, pendingSelect: pending, clearPending });
  }, [ready, live, address, label, start, end, pending, clearPending, onChange]);
  useEffect(() => () => onChange(null), [onChange]);
  return null;
}
