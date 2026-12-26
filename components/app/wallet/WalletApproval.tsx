"use client";

/**
 * Dialogs of the wallets built into CUSP: approving what they are about to sign (lib/cusp/wallet-approval.ts), and showing
 * the wallet's key so it can be backed up or moved to another wallet.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { onApproval, type Approval } from "@/lib/cusp/wallet-approval";
import { exportKey, wipe } from "@/lib/cusp/passkey";
import { ActionButton } from "../ui";
import { BuiltInWalletAdapter } from "./BuiltInWallet";
import { KeyText } from "./KeyText";
import { Head, Problem } from "./SignInSheet";
import styles from "./WalletButton.module.css";

export function WalletApproval() {
  const [current, setCurrent] = useState<Approval | null>(null);
  useEffect(() => onApproval(setCurrent), []);
  return <AnimatePresence>{current ? <Ask key={current.id} a={current} /> : null}</AnimatePresence>;
}

function Ask({ a }: { a: Approval }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog onClose={a.cancel}>
      <Head title={a.title} onClose={a.cancel}>
        From your wallet <span className="t-mono">{`${a.address.slice(0, 4)}…${a.address.slice(-4)}`}</span>
      </Head>
      <ul className={styles.approveLines}>
        {a.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <Problem text={problem} />
      <div className={styles.actions}>
        <ActionButton
          full
          busy={busy}
          onClick={async () => {
            setBusy(true);
            setProblem(null);
            setProblem(await a.run());
            setBusy(false);
          }}
        >
          {a.approve}
        </ActionButton>
        <ActionButton full variant="secondary" onClick={a.cancel}>
          Cancel
        </ActionButton>
      </div>
    </Dialog>
  );
}

/** Shows the connected built-in wallet's private key after a warning, and the passkey for a passkey wallet. */
export function ExportKey({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <AnimatePresence>{open ? <Export onClose={onClose} /> : null}</AnimatePresence>;
}

function Export({ onClose }: { onClose: () => void }) {
  const { wallet } = useWallet();
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const adapter = wallet?.adapter;
  if (!(adapter instanceof BuiltInWalletAdapter)) return null;
  const show = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const k = await adapter.reveal();
      setSecret(exportKey(k));
      wipe(k);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog onClose={onClose}>
      <Head title="Export private key" onClose={onClose}>
        Phantom, Solflare, Backpack and other Solana wallets can import this key and open the same address. Anyone who has it can move your funds, so show it to no one.
      </Head>
      {secret ? <KeyText secret={secret} /> : null}
      <Problem text={problem} />
      <div className={styles.actions}>
        {secret ? (
          <ActionButton full onClick={onClose}>
            Done
          </ActionButton>
        ) : (
          <ActionButton full busy={busy} onClick={() => void show()}>
            Show my key
          </ActionButton>
        )}
      </div>
    </Dialog>
  );
}

function Dialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <motion.div className={styles.overlay} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        ref={box}
        tabIndex={-1}
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cusp-signin-title"
        initial={{ opacity: 0, y: 30, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.98 }}
        transition={{ type: "spring", duration: 0.4, bounce: 0.1 }}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}
