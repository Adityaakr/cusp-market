"use client";

/**
 * Sign-in button and account menu. Signed out, it opens the sign-in dialog (SignInSheet.tsx). Connecting signs in to the
 * gateway with one message signature, or the email account's token (components/app/api.tsx). Signed in, it shows the
 * account's credits and the account, with a Top up link beside it and a menu: the credits next to the USDC still in the
 * wallet, top up, copy address, keys, usage, sign out, and the private key of a wallet built into CUSP.
 */
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { accountLabel } from "@/lib/cusp/account";
import { coinName } from "@/lib/cusp/credits";
import { walletBalances } from "@/lib/cusp/deposit";
import { PRIVY_WALLET_NAME } from "@/lib/cusp/privy";
import { addr, credits as creditsText, fromMicro, microUsdc } from "@/lib/cusp/format";
import { springDrawer } from "@/lib/tokens";
import { useApi, useQuery } from "../api";
import { usePrivyBridge } from "../privy/PrivyHost";
import { useToast } from "../Toast";
import { AnimatedNumber, cx } from "../ui";
import { type AccountAdapter, AccountWalletName } from "./AccountAdapter";
import { BrowserWalletName, PasskeyWalletName } from "./BuiltInWallet";
import { LocalWalletName } from "./LocalWalletAdapter";
import { SignInSheet } from "./SignInSheet";
import { ExportKey } from "./WalletApproval";
import styles from "./WalletButton.module.css";

export function useWalletModal() {
  return {
    open: () => window.dispatchEvent(new CustomEvent("cusp:wallet-modal")),
  };
}

export function WalletButton({ full }: { full?: boolean }) {
  const { connecting, disconnect, wallet } = useWallet();
  const { publicKey } = useWallet();
  const signer = publicKey ? { publicKey: publicKey.toBase58() } : null;
  const { connection } = useConnection();
  const { api, session, signIn, signOut, signingIn, version } = useApi();
  const toast = useToast();
  const [modal, setModal] = useState(false);
  const [menu, setMenu] = useState(false);
  const [exporting, setExporting] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeModal = useCallback(() => setModal(false), []);
  const closeExport = useCallback(() => setExporting(false), []);
  const account = useQuery((a) => a.account(session?.token ?? null), [session?.token], { enabled: !!session || api.source === "sample", refreshMs: 20_000 });
  const credits = account.data ? fromMicro(account.data.balance.creditsMicro) : undefined;
  // The wallet's own USDC, read when the menu opens: money that is not credits yet.
  const mints = useQuery((a) => a.depositInfo(), [], { enabled: menu && !!session }).data?.mints;
  const [held, setHeld] = useState<{ owner: string; micro: Record<string, bigint> } | "unread" | null>(null);
  const owner = signer?.publicKey ?? null;
  useEffect(() => {
    if (!menu || !publicKey || !mints) return;
    let alive = true;
    walletBalances(connection, publicKey, mints.map((m) => m.mint)).then(
      (b) => alive && setHeld({ owner: publicKey.toBase58(), micro: b.micro }),
      () => alive && setHeld("unread"),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, owner, mints, connection, version]);
  const holds = (mint: string) => (held === "unread" ? "Not available" : held && held.owner === owner ? microUsdc(held.micro[mint] ?? 0n) : "…");

  useEffect(() => {
    const open = () => setModal(true);
    window.addEventListener("cusp:wallet-modal", open);
    return () => window.removeEventListener("cusp:wallet-modal", open);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const privy = usePrivyBridge();
  const embedded = wallet?.adapter.name === PRIVY_WALLET_NAME;
  const accountEmail = wallet?.adapter.name === AccountWalletName ? (wallet.adapter as AccountAdapter).email : embedded ? (privy?.label ?? null) : null;
  const passkey = wallet?.adapter.name === PasskeyWalletName;
  const builtIn = passkey || wallet?.adapter.name === BrowserWalletName;
  const waiting = builtIn || embedded ? "Signing in…" : "Check your wallet…";

  return (
    <div className={cx(styles.wrap, full && styles.full)} ref={menuRef}>
      {signer && session ? (
        <Link className={styles.topUp} href="/app/credits#top-up">
          Top up
        </Link>
      ) : null}
      {signer && (session || api.source === "sample") ? (
        <button type="button" className={styles.connected} onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu">
          <span className={styles.avatar} aria-hidden="true">
            {wallet?.adapter.icon ? <img src={wallet.adapter.icon} alt="" width={18} height={18} /> : null}
          </span>
          <span className={styles.connectedText}>
            <span className={styles.balance}>Credits {credits === undefined ? "—" : <AnimatedNumber value={credits} format={(n) => creditsText(n, { unit: false })} />}</span>
            <span className={styles.address}>{accountEmail ? accountLabel({ email: accountEmail, address: signer.publicKey }) : addr(signer.publicKey)}</span>
          </span>
        </button>
      ) : signer ? (
        // Wallet connected, gateway session not yet: one step, Sign in. The address shows once signed in.
        <button type="button" className={styles.connect} onClick={() => void signIn()} disabled={signingIn} title={`Sign in as ${signer.publicKey}`}>
          <span className={styles.roll}>
            <span className={styles.track}>
              <span>{signingIn ? waiting : "Sign in"}</span>
              <span aria-hidden="true">{signingIn ? waiting : "Sign in"}</span>
            </span>
          </span>
        </button>
      ) : (
        <button type="button" className={styles.connect} onClick={() => setModal(true)} disabled={connecting}>
          <span className={styles.roll}>
            <span className={styles.track}>
              <span>{connecting ? "Connecting…" : "Sign in"}</span>
              <span aria-hidden="true">{connecting ? "Connecting…" : "Sign in"}</span>
            </span>
          </span>
        </button>
      )}

      <AnimatePresence>
        {menu && signer ? (
          <motion.div
            className={styles.menu}
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={springDrawer}
          >
            <div className={styles.menuHead}>
              <span className="t-subtitle">{accountEmail || embedded ? "CUSP account" : (wallet?.adapter.name ?? "Wallet")}</span>
              {accountEmail ? <span className={styles.menuEmail}>{accountEmail}</span> : null}
              <span className={styles.menuAddress}>{signer.publicKey}</span>
              {passkey ? <span className={styles.keyNote}>Made from your passkey. Keep large amounts in a hardware or extension wallet.</span> : null}
              {wallet?.adapter.name === BrowserWalletName ? <span className={styles.keyNote}>Kept encrypted in this browser. Clearing its data deletes it, so save the private key.</span> : null}
              {embedded ? <span className={styles.keyNote}>Privy holds this wallet for your email.</span> : null}
              {wallet?.adapter.name === AccountWalletName || wallet?.adapter.name === LocalWalletName ? (
                <span className={styles.keyNote}>Key stored in this browser&apos;s local storage.</span>
              ) : null}
            </div>
            {session ? (
              <div className={styles.funds}>
                <dl className={styles.fundRows}>
                  <div>
                    <dt>Credits</dt>
                    <dd>{credits === undefined ? "…" : creditsText(credits)}</dd>
                  </div>
                  {(mints ?? []).map((m) => (
                    <div key={m.mint}>
                      <dt>{coinName(m.name)} in wallet</dt>
                      <dd>{holds(m.mint)}</dd>
                    </div>
                  ))}
                </dl>
                <p className={styles.fundNote}>Requests are paid from credits. Top up turns USDC in your wallet into credits, 1:1.</p>
                <Link role="menuitem" className={styles.fundAction} href="/app/credits#top-up" onClick={() => setMenu(false)}>
                  Top up
                </Link>
              </div>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                navigator.clipboard?.writeText(signer.publicKey);
                toast.push({ tone: "info", title: "Address copied" });
                setMenu(false);
              }}
            >
              Copy address
            </button>
            {builtIn ? (
              <button
                type="button"
                role="menuitem"
                className={styles.menuItem}
                onClick={() => {
                  setExporting(true);
                  setMenu(false);
                }}
              >
                Export private key
              </button>
            ) : null}
            {api.source === "live" && !session ? (
              <button type="button" role="menuitem" className={styles.menuItem} disabled={signingIn} onClick={() => void signIn()}>
                {signingIn ? "Signing in…" : "Sign in to the gateway"}
              </button>
            ) : null}
            <Link role="menuitem" className={styles.menuItem} href="/app/credits" onClick={() => setMenu(false)}>
              Credits
            </Link>
            <Link role="menuitem" className={styles.menuItem} href="/app/activity" onClick={() => setMenu(false)}>
              Activity
            </Link>
            <Link role="menuitem" className={styles.menuItem} href="/app/keys" onClick={() => setMenu(false)}>
              API keys
            </Link>
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                signOut();
                disconnect();
                if (embedded) void privy?.logout();
                setMenu(false);
              }}
            >
              Sign out
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <SignInSheet open={modal} onClose={closeModal} />
      <ExportKey open={exporting} onClose={closeExport} />
    </div>
  );
}
