"use client";

/**
 * Sign-in button and sheet. Email comes first: it opens a CUSP account with an embedded Solana key
 * (lib/cusp/account.ts says what this build does with it). A Solana wallet comes second: Wallet Standard wallets
 * the browser has (Phantom, Backpack, Solflare…) and the local test key. Connecting signs in to the gateway with
 * one message signature (components/app/api.tsx). Signed in, it shows the account's credits and the account, with
 * a menu: copy address, keys, usage, sign out.
 */
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ACCOUNT_BACKEND, accountLabel, isValidEmail } from "@/lib/cusp/account";
import { addr, fromMicro, usdc } from "@/lib/cusp/format";
import { springDrawer } from "@/lib/tokens";
import { useApi, useQuery } from "../api";
import { useToast } from "../Toast";
import { AnimatedNumber, cx } from "../ui";
import { AccountAdapter, AccountWalletName } from "./AccountAdapter";
import { LocalWalletName } from "./LocalWalletAdapter";
import styles from "./WalletButton.module.css";

export function useWalletModal() {
  return {
    open: () => window.dispatchEvent(new CustomEvent("cusp:wallet-modal")),
  };
}

export function WalletButton({ full }: { full?: boolean }) {
  const { wallets, select, connecting, disconnect, wallet } = useWallet();
  const { publicKey } = useWallet();
  const signer = publicKey ? { publicKey: publicKey.toBase58() } : null;
  const { api, session, signIn, signOut, signingIn } = useApi();
  const toast = useToast();
  const [modal, setModal] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const account = useQuery((a) => a.account(session?.token ?? null), [session?.token], { enabled: !!session || api.source === "sample" });
  const credits = account.data ? fromMicro(account.data.balance.creditsMicro) : undefined;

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

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setModal(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modal]);

  const choose = (name: WalletName) => {
    select(name);
    setModal(false);
  };

  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const accountAdapter = wallets.find((w) => w.adapter.name === AccountWalletName)?.adapter as AccountAdapter | undefined;
  const signInWithEmail = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isValidEmail(email)) {
      setEmailError("Enter an email address like you@example.com.");
      return;
    }
    if (!accountAdapter) return;
    setEmailError(null);
    accountAdapter.setEmail(email);
    choose(AccountWalletName);
  };
  const accountEmail = wallet?.adapter.name === AccountWalletName ? (wallet.adapter as AccountAdapter).email : null;

  const listed = wallets.filter(
    (w) => w.adapter.name !== AccountWalletName && (w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable),
  );
  const hasBrowserWallet = listed.some((w) => w.adapter.name !== LocalWalletName);

  return (
    <div className={cx(styles.wrap, full && styles.full)} ref={menuRef}>
      {signer && (session || api.source === "sample") ? (
        <button type="button" className={styles.connected} onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu">
          <span className={styles.avatar} aria-hidden="true">
            {wallet?.adapter.icon ? <img src={wallet.adapter.icon} alt="" width={18} height={18} /> : null}
          </span>
          <span className={styles.connectedText}>
            <span className={styles.balance}>{credits === undefined ? "—" : <AnimatedNumber value={credits} format={(n) => usdc(n)} />}</span>
            <span className={styles.address}>{accountEmail ? accountLabel({ email: accountEmail, address: signer.publicKey }) : addr(signer.publicKey)}</span>
          </span>
        </button>
      ) : signer ? (
        // Wallet connected, gateway session not yet: one clear next step, and the wallet chip to switch or disconnect.
        <span className={styles.pending}>
          <button type="button" className={styles.chip} onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu" title={signer.publicKey}>
            {wallet?.adapter.icon ? <img src={wallet.adapter.icon} alt="" width={16} height={16} /> : null}
            {addr(signer.publicKey)}
          </button>
          <button type="button" className={styles.connect} onClick={() => void signIn()} disabled={signingIn}>
            <span className={styles.roll}>
              <span className={styles.track}>
                <span>{signingIn ? "Check your wallet…" : "Sign in"}</span>
                <span aria-hidden="true">{signingIn ? "Check your wallet…" : "Sign in"}</span>
              </span>
            </span>
          </button>
        </span>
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
              <span className="t-subtitle">{accountEmail ? "CUSP account" : (wallet?.adapter.name ?? "Wallet")}</span>
              {accountEmail ? <span className={styles.menuEmail}>{accountEmail}</span> : null}
              <span className={styles.menuAddress}>{signer.publicKey}</span>
            </div>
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
                setMenu(false);
              }}
            >
              Sign out
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {modal ? (
          <motion.div
            className={styles.overlay}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setModal(false)}
          >
            <motion.div
              className={styles.modal}
              role="dialog"
              aria-modal="true"
              aria-label="Sign in"
              initial={{ opacity: 0, y: 30, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={{ type: "spring", duration: 0.5, bounce: 0.15 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.modalHead}>
                <p className="t-subtitle">[ sign in ]</p>
                <h2 className="t-title-24">Sign in to CUSP</h2>
                <p className={cx("t-body-14", styles.modalSub)}>
                  Use your email. Your account gets a Solana key for USDC payments and receipts; you do not have to manage it.
                </p>
              </div>
              <form className={styles.emailForm} onSubmit={signInWithEmail} noValidate>
                <label className={styles.emailLabel} htmlFor="cusp-signin-email">
                  Email
                </label>
                <div className={styles.emailRow}>
                  <input
                    id="cusp-signin-email"
                    className={styles.emailInput}
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailError(null);
                    }}
                    aria-invalid={emailError ? true : undefined}
                    aria-describedby="cusp-signin-note"
                  />
                  <button type="submit" className={styles.emailSubmit}>
                    Continue
                  </button>
                </div>
                {emailError ? (
                  <p className={styles.emailError} role="alert">
                    {emailError}
                  </p>
                ) : null}
                <p id="cusp-signin-note" className={cx("t-body-12", styles.modalNote)}>
                  {ACCOUNT_BACKEND.disclosure}
                </p>
              </form>
              <p className={styles.divider}>
                <span>or use a Solana wallet</span>
              </p>
              <ul className={styles.walletList}>
                {listed.map((w, i) => (
                  <motion.li
                    key={w.adapter.name}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ type: "tween", ease: [0.25, 1, 0.5, 1], duration: 0.5, delay: 0.05 + i * 0.05 }}
                  >
                    <button type="button" className={styles.walletRow} onClick={() => choose(w.adapter.name)}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={w.adapter.icon} alt="" width={28} height={28} className={styles.walletIcon} />
                      <span className={styles.walletName}>{w.adapter.name}</span>
                      <span className={styles.walletState}>
                        {w.adapter.name === LocalWalletName ? "test key, this browser" : w.readyState === WalletReadyState.Installed ? "detected" : "available"}
                      </span>
                    </button>
                  </motion.li>
                ))}
              </ul>
              {!hasBrowserWallet ? (
                <p className={cx("t-body-14", styles.modalFoot)}>
                  No browser wallet found. Install Phantom, Backpack or Solflare to use your own keys; it will appear here.
                </p>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
