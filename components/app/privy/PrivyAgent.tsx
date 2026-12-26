"use client";

/**
 * Privy itself, loaded on demand by PrivyHost. Sign-in is an emailed code. A Solana wallet is made for every user who
 * has none. Signing in sends the gateway Privy's access token, so it needs no signature. A transaction is approved in
 * the same dialog as the built-in wallets' (lib/cusp/wallet-approval.ts), which says what it does; Privy only signs it.
 */
import { PrivyProvider, useLogin, usePrivy, type PrivyClientConfig } from "@privy-io/react-auth";
import { useStandardWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { WalletError, WalletNotConnectedError, WalletSendTransactionError, WalletSignTransactionError, type SendTransactionOptions } from "@solana/wallet-adapter-base";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import type { Connection, Transaction, TransactionSignature, VersionedTransaction } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { PRIVY_CHAIN, PRIVY_EXPLORER, onTestCluster, privyLabel } from "@/lib/cusp/privy";
import { transactionLines } from "@/lib/cusp/tx-summary";
import { askApproval } from "@/lib/cusp/wallet-approval";
import type { PrivyBridge } from "./PrivyHost";

type StdWallet = ConstructorParameters<typeof StandardWalletAdapter>[0]["wallet"];

/**
 * The embedded wallet as a wallet adapter, refusing any send that is not on the test network. The app sends what Privy
 * signed itself: Privy's own send reports the transaction only once its last window is closed, so a tab closed there
 * would leave a top-up that was paid and never credited.
 */
class EmbeddedWalletAdapter extends StandardWalletAdapter {
  async sendTransaction<T extends Transaction | VersionedTransaction>(
    transaction: T,
    connection: Connection,
    options?: SendTransactionOptions,
  ): Promise<TransactionSignature> {
    if (!onTestCluster(connection.rpcEndpoint)) throw new WalletSendTransactionError("This wallet cannot send on this network.");
    const address = this.publicKey?.toBase58();
    if (!address || !this.signTransaction) throw new WalletNotConnectedError();
    // The app builds legacy transactions only, and only those can be read out in the dialog.
    if ("version" in transaction) throw new WalletSendTransactionError("This wallet cannot read this kind of transaction.");
    const { signers, ...send } = options ?? {};
    const tx = await this.prepareTransaction(transaction, connection, send);
    if (signers?.length) tx.partialSign(...signers);
    let signed: Transaction;
    try {
      signed = await askApproval({ title: "Approve this transaction", lines: transactionLines(tx), address, approve: "Approve" }, () => this.signTransaction!(tx));
    } catch (e) {
      throw new WalletSignTransactionError((e as Error).message, e);
    }
    try {
      return await connection.sendRawTransaction(await signed.serialize(), { ...send, preflightCommitment: send.preflightCommitment ?? connection.commitment });
    } catch (e) {
      throw e instanceof WalletError ? e : new WalletSendTransactionError((e as Error).message, e);
    }
  }
}

const CONFIG: PrivyClientConfig = {
  loginMethods: ["email"],
  appearance: { theme: "light", accentColor: "#181818", walletChainType: "solana-only", landingHeader: "Sign in to CUSP", showWalletLoginFirst: false },
  embeddedWallets: {
    ethereum: { createOnLogin: "off" },
    solana: { createOnLogin: "users-without-wallets" },
    // Privy's windows for signing are off: every send asks in the app's own dialog above.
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
  const { ready, authenticated, user, logout, getAccessToken } = usePrivy();
  const { wallets } = useStandardWallets();
  const [pending, setPending] = useState(false);
  const { login } = useLogin({ onComplete: () => setPending(true) });

  // Privy's functions change identity between renders; the bridge reads the latest through refs so it only changes
  // when a value the app shows does (a new bridge re-renders the app, which must not loop back here).
  const fns = useRef({ login, logout, getAccessToken, authenticated });
  fns.current = { login, logout, getAccessToken, authenticated };
  const start = useCallback(() => {
    // Privy still knows this person (the app signed out of the wallet only): go straight to their wallet.
    if (fns.current.authenticated) setPending(true);
    else fns.current.login({ loginMethods: ["email"] });
  }, []);
  const accessToken = useCallback(() => fns.current.getAccessToken(), []);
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
    onChange({ ready, adapter: live, label, login: start, logout: end, accessToken, pendingSelect: pending, clearPending });
  }, [ready, live, address, label, start, end, accessToken, pending, clearPending, onChange]);
  useEffect(() => () => onChange(null), [onChange]);
  return null;
}
