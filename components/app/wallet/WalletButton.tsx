"use client";

/**
 * Wallet connect button and picker. Lists Wallet Standard wallets the browser
 * has (Phantom, Backpack, Solflare…) and the CUSP local wallet. Connected, it
 * shows the address and USDC balance with a menu: copy, faucet, disconnect.
 */
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { FAUCET_AMOUNT } from "@/lib/cusp";
import { addr, usd } from "@/lib/cusp/format";
import { springDrawer } from "@/lib/tokens";
import { useAction, useCusp, useCuspQuery, useSigner } from "../cusp";
import { useToast } from "../Toast";
import { AnimatedNumber, cx } from "../ui";
import { LocalWalletName } from "./LocalWalletAdapter";
import styles from "./WalletButton.module.css";

export function useWalletModal() {
  return {
    open: () => window.dispatchEvent(new CustomEvent("cusp:wallet-modal")),
  };
}

export function WalletButton({ full }: { full?: boolean }) {
  const { wallets, select, connecting, disconnect, wallet } = useWallet();
  const signer = useSigner();
  const { client } = useCusp();
  const toast = useToast();
  const { run, pending } = useAction();
  const [modal, setModal] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const balance = useCuspQuery((c) => (signer ? c.getUsdcBalance(signer.publicKey) : Promise.resolve(0)), [signer?.publicKey]);

  useEffect(() => {
    const open = () => setModal(true);
    window.addEventListener("cusp:wallet-modal", open);
    return () => window.removeEventListener("cusp:wallet-modal", open);
  }, []);

  // Fund a wallet the first time it connects, where a faucet exists (local mode and the local stack).
  useEffect(() => {
    if (!signer || !client) return;
    client
      .welcome(signer.publicKey)
      .then((granted) => {
        if (granted != null) toast.push({ tone: "info", title: `${FAUCET_AMOUNT.toLocaleString("en-US")} USDC added to your wallet from the local faucet` });
      })
      .catch(() => undefined);
  }, [signer, client, toast]);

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

  const listed = wallets.filter(
    (w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable,
  );
  const hasBrowserWallet = listed.some((w) => w.adapter.name !== LocalWalletName);

  return (
    <div className={cx(styles.wrap, full && styles.full)} ref={menuRef}>
      {signer ? (
        <button type="button" className={styles.connected} onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu">
          <span className={styles.avatar} aria-hidden="true">
            {wallet?.adapter.icon ? <img src={wallet.adapter.icon} alt="" width={18} height={18} /> : null}
          </span>
          <span className={styles.connectedText}>
            <span className={styles.balance}>
              {balance.data === undefined ? "—" : <AnimatedNumber value={balance.data} format={usd} />}
            </span>
            <span className={styles.address}>{addr(signer.publicKey)}</span>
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
              <span className="t-subtitle">{wallet?.adapter.name ?? "Wallet"}</span>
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
            {client?.hasFaucet ? (
              <button
                type="button"
                role="menuitem"
                className={styles.menuItem}
                disabled={pending === "faucet"}
                onClick={() =>
                  run("faucet", () => client.requestUsdc(signer.publicKey, FAUCET_AMOUNT), `${FAUCET_AMOUNT.toLocaleString("en-US")} USDC added from the local faucet`)
                }
              >
                Get {FAUCET_AMOUNT.toLocaleString("en-US")} USDC (local faucet)
              </button>
            ) : null}
            <Link role="menuitem" className={styles.menuItem} href="/app/portfolio" onClick={() => setMenu(false)}>
              Portfolio
            </Link>
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                disconnect();
                setMenu(false);
              }}
            >
              Disconnect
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
                <p className="t-subtitle">[ connect ]</p>
                <h2 className="t-title-24">Connect a Solana wallet</h2>
                <p className={cx("t-body-14", styles.modalSub)}>
                  Bids, channels and resale orders are signed by your wallet. The local wallet keeps a key in this browser so you can try the full
                  lifecycle without an extension.
                </p>
              </div>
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
                        {w.adapter.name === LocalWalletName ? "in this browser" : w.readyState === WalletReadyState.Installed ? "detected" : "available"}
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
