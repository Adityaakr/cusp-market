"use client";

/**
 * Sign-in button and sheet. Sign-in is an external Solana wallet: the Wallet Standard wallets the browser has
 * (Phantom, Solflare, Backpack…), or the Mobile Wallet Adapter on Android. With none, the sheet links to Phantom and,
 * on a phone, opens CUSP inside the Phantom app. A browser that still holds a key from an earlier email sign-in (or
 * the browser key) is offered that account too, so its credits stay reachable; no new ones are made. Connecting
 * signs in to the gateway with one message signature (components/app/api.tsx). Signed in, it shows the account's
 * credits and the account, with a menu: copy address, keys, usage, sign out.
 */
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { accountLabel, savedAccountEmails } from "@/lib/cusp/account";
import { addr, fromMicro, usdc } from "@/lib/cusp/format";
import { springDrawer } from "@/lib/tokens";
import { useApi, useQuery } from "../api";
import { useToast } from "../Toast";
import { AnimatedNumber, cx } from "../ui";
import { AccountAdapter, AccountWalletName } from "./AccountAdapter";
import { LOCAL_WALLET_KEY, LocalWalletName } from "./LocalWalletAdapter";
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

  const accountAdapter = wallets.find((w) => w.adapter.name === AccountWalletName)?.adapter as AccountAdapter | undefined;
  const openSaved = (email: string) => {
    if (!accountAdapter) return;
    accountAdapter.setEmail(email);
    choose(AccountWalletName);
  };
  const accountEmail = wallet?.adapter.name === AccountWalletName ? (wallet.adapter as AccountAdapter).email : null;

  // External wallets only. The two browser-held adapters stay registered so saved sessions reconnect, but are listed
  // below only when this browser already holds their key.
  const listed = wallets.filter(
    (w) =>
      w.adapter.name !== AccountWalletName &&
      w.adapter.name !== LocalWalletName &&
      (w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable),
  );
  const [saved, setSaved] = useState<{ emails: string[]; browserKey: boolean; touch: boolean; here: string }>({ emails: [], browserKey: false, touch: false, here: "" });
  useEffect(() => {
    if (!modal) return;
    try {
      const keys = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i) ?? "");
      setSaved({
        emails: savedAccountEmails(keys),
        browserKey: !!window.localStorage.getItem(LOCAL_WALLET_KEY),
        touch: window.matchMedia("(pointer: coarse)").matches,
        here: window.location.href,
      });
    } catch {
      // Storage blocked: offer external wallets only.
    }
  }, [modal]);
  const savedRows = saved.emails.length + (saved.browserKey ? 1 : 0);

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
        // Wallet connected, gateway session not yet: one step, Sign in. The address shows once signed in.
        <button type="button" className={styles.connect} onClick={() => void signIn()} disabled={signingIn} title={`Sign in as ${signer.publicKey}`}>
          <span className={styles.roll}>
            <span className={styles.track}>
              <span>{signingIn ? "Check your wallet…" : "Sign in"}</span>
              <span aria-hidden="true">{signingIn ? "Check your wallet…" : "Sign in"}</span>
            </span>
          </span>
        </button>
      ) : (
        <button type="button" className={styles.connect} onClick={() => setModal(true)} disabled={connecting}>
          <span className={styles.roll}>
            <span className={styles.track}>
              <span>{connecting ? "Connecting…" : "Connect wallet"}</span>
              <span aria-hidden="true">{connecting ? "Connecting…" : "Connect wallet"}</span>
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
              aria-label="Connect a wallet"
              initial={{ opacity: 0, y: 30, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={{ type: "spring", duration: 0.5, bounce: 0.15 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.modalHead}>
                <p className="t-subtitle">[ sign in ]</p>
                <h2 className="t-title-24">Connect a wallet</h2>
                <p className={cx("t-body-14", styles.modalSub)}>
                  Sign in with your Solana wallet. You approve one message to prove the address is yours; it costs nothing and moves no funds.
                </p>
              </div>
              {listed.length ? (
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
                        <span className={styles.walletState}>{w.readyState === WalletReadyState.Installed ? "Detected" : "Available"}</span>
                      </button>
                    </motion.li>
                  ))}
                </ul>
              ) : (
                <div className={styles.noWallet}>
                  <p className={styles.noWalletTitle}>No Solana wallet in this browser yet</p>
                  <p className={cx("t-body-14", styles.modalSub)}>
                    {saved.touch
                      ? "Open CUSP inside the Phantom app, or install a wallet and come back."
                      : "Install Phantom, Solflare or Backpack, then reload this page. Your wallet appears here."}
                  </p>
                  <div className={styles.noWalletActions}>
                    {saved.touch && saved.here ? (
                      <a className={styles.getWallet} href={`https://phantom.app/ul/browse/${encodeURIComponent(saved.here)}?ref=${encodeURIComponent(new URL(saved.here).origin)}`}>
                        Open in Phantom
                      </a>
                    ) : null}
                    <a className={saved.touch ? styles.getWalletQuiet : styles.getWallet} href="https://phantom.app/download" target="_blank" rel="noreferrer">
                      Get a wallet ↗
                    </a>
                    {!saved.touch ? (
                      <button type="button" className={styles.getWalletQuiet} onClick={() => window.location.reload()}>
                        Reload
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
              {savedRows ? (
                <>
                  <p className={styles.divider}>
                    <span>saved in this browser</span>
                  </p>
                  <ul className={styles.walletList}>
                    {saved.emails.map((email) => (
                      <li key={email}>
                        <button type="button" className={styles.walletRow} onClick={() => openSaved(email)}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {accountAdapter ? <img src={accountAdapter.icon} alt="" width={28} height={28} className={styles.walletIcon} /> : null}
                          <span className={styles.walletName}>{email}</span>
                          <span className={styles.walletState}>CUSP account</span>
                        </button>
                      </li>
                    ))}
                    {saved.browserKey ? (
                      <li>
                        <button type="button" className={styles.walletRow} onClick={() => choose(LocalWalletName)}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={wallets.find((w) => w.adapter.name === LocalWalletName)?.adapter.icon} alt="" width={28} height={28} className={styles.walletIcon} />
                          <span className={styles.walletName}>Browser key</span>
                          <span className={styles.walletState}>Saved key</span>
                        </button>
                      </li>
                    ) : null}
                  </ul>
                </>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
