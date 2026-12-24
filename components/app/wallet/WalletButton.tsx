"use client";

/**
 * Sign-in button and sheet. When Privy is set up (lib/cusp/privy.ts) the sheet opens with email, Google and passkey,
 * each of which gives the user a Solana wallet. Then, or alone when it is not, the external Solana wallets: the
 * Wallet Standard wallets the browser has (Phantom, Solflare, Backpack…), or the Mobile Wallet Adapter on Android.
 * With none, the sheet links to Phantom and,
 * on a phone, opens CUSP inside the Phantom app. A browser that still holds a key from an earlier email sign-in (or
 * the browser key) is offered that account too, so its credits stay reachable; no new ones are made. Connecting
 * signs in to the gateway with one message signature (components/app/api.tsx). Signed in, it shows the account's
 * credits and the account, with a Top up link beside it and a menu: the credits next to the USDC still in the wallet,
 * top up, copy address, keys, usage, sign out.
 */
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { accountLabel, savedAccountEmails } from "@/lib/cusp/account";
import { coinName } from "@/lib/cusp/credits";
import { walletBalances } from "@/lib/cusp/deposit";
import { PRIVY_METHODS, PRIVY_WALLET_NAME, type PrivyMethod } from "@/lib/cusp/privy";
import { addr, credits as creditsText, fromMicro, microUsdc } from "@/lib/cusp/format";
import { springDrawer } from "@/lib/tokens";
import { useApi, useQuery } from "../api";
import { usePrivyBridge } from "../privy/PrivyHost";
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
  const { connection } = useConnection();
  const { api, session, signIn, signOut, signingIn, version } = useApi();
  const toast = useToast();
  const [modal, setModal] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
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
  const privy = usePrivyBridge();
  const embedded = wallet?.adapter.name === PRIVY_WALLET_NAME;
  const accountEmail = wallet?.adapter.name === AccountWalletName ? (wallet.adapter as AccountAdapter).email : embedded ? (privy?.label ?? null) : null;
  // Privy's options show once it is ready: if it cannot start (no network, a misconfigured app), the sheet is the
  // wallet-only one, with no button that does nothing.
  const privyOn = !!privy?.ready;
  const startPrivy = (method: PrivyMethod) => {
    setModal(false);
    privy?.login(method);
  };

  // External wallets only. The two browser-held adapters stay registered so saved sessions reconnect, but are listed
  // below only when this browser already holds their key.
  const listed = wallets.filter(
    (w) =>
      w.adapter.name !== AccountWalletName &&
      w.adapter.name !== LocalWalletName &&
      w.adapter.name !== PRIVY_WALLET_NAME &&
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
              <span className="t-subtitle">{accountEmail || embedded ? "CUSP account" : (wallet?.adapter.name ?? "Wallet")}</span>
              {accountEmail ? <span className={styles.menuEmail}>{accountEmail}</span> : null}
              <span className={styles.menuAddress}>{signer.publicKey}</span>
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
              aria-label={privyOn ? "Sign in to CUSP" : "Connect a wallet"}
              initial={{ opacity: 0, y: 30, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={{ type: "spring", duration: 0.5, bounce: 0.15 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.modalHead}>
                <p className="t-subtitle">[ sign in ]</p>
                <h2 className="t-title-24">{privyOn ? "Sign in to CUSP" : "Connect a wallet"}</h2>
                <p className={cx("t-body-14", styles.modalSub)}>
                  {privyOn
                    ? "Use your email, Google or a passkey and your account comes with a Solana wallet for USDC. Or connect a wallet you already have."
                    : "Sign in with your Solana wallet. You approve one message to prove the address is yours; it costs nothing and moves no funds."}
                </p>
              </div>
              {privyOn ? (
                <>
                  <ul className={styles.walletList}>
                    {PRIVY_METHODS.map((m) => (
                      <li key={m.id}>
                        <button type="button" className={styles.walletRow} onClick={() => startPrivy(m.id)}>
                          <span className={styles.methodIcon} aria-hidden="true">
                            <MethodIcon id={m.id} />
                          </span>
                          <span className={styles.walletName}>{m.label}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className={styles.divider}>
                    <span>or use a Solana wallet</span>
                  </p>
                </>
              ) : null}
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
              ) : privyOn ? (
                <p className={cx("t-body-14", styles.noWalletLine)}>
                  No Solana wallet in this browser.{" "}
                  <a href={saved.touch && saved.here ? `https://phantom.app/ul/browse/${encodeURIComponent(saved.here)}?ref=${encodeURIComponent(new URL(saved.here).origin)}` : "https://phantom.app/download"} target="_blank" rel="noreferrer">
                    {saved.touch ? "Open in Phantom ↗" : "Get a wallet ↗"}
                  </a>
                </p>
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
                  <p className={cx("t-body-12", styles.keyNote)}>
                    These keys are stored in this browser&apos;s local storage. Anyone who can use this browser profile can use them, and clearing site data deletes them.
                  </p>
                </>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Line icons for the Privy sign-in methods, drawn in the text colour. */
function MethodIcon({ id }: { id: PrivyMethod }) {
  const common = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (id === "email")
    return (
      <svg {...common}>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m4 7 8 6 8-6" />
      </svg>
    );
  if (id === "google")
    return (
      <svg {...common}>
        <path d="M20.5 12.2c0-.6-.1-1.2-.2-1.7H12v3.3h4.8a4.2 4.2 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.6-3.9 2.6-6.5Z" />
        <path d="M12 21c2.4 0 4.4-.8 5.9-2.2L15 16.5c-.8.5-1.8.9-3 .9-2.3 0-4.3-1.6-5-3.7H4v2.3A9 9 0 0 0 12 21Z" />
        <path d="M7 13.7a5.4 5.4 0 0 1 0-3.4V8H4a9 9 0 0 0 0 8l3-2.3Z" />
        <path d="M12 6.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6A9 9 0 0 0 4 8l3 2.3c.7-2.1 2.7-3.7 5-3.7Z" />
      </svg>
    );
  return (
    <svg {...common}>
      <circle cx="8" cy="12" r="4" />
      <path d="M12 12h9M18 12v3M21 12v2" />
    </svg>
  );
}
