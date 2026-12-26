"use client";

import { useState } from "react";
import { useToast } from "../Toast";
import { MiniButton } from "../ui";
import styles from "./WalletButton.module.css";

/** A private key, hidden until asked for, with a copy button. */
export function KeyText({ secret }: { secret: string }) {
  const [shown, setShown] = useState(false);
  const toast = useToast();
  return (
    <div className={styles.keyBox}>
      <code className={styles.keyValue}>{shown ? secret : "•".repeat(44)}</code>
      <div className={styles.keyActions}>
        <MiniButton onClick={() => setShown((v) => !v)}>{shown ? "Hide" : "Show"}</MiniButton>
        <MiniButton
          solid
          onClick={() => {
            navigator.clipboard?.writeText(secret).then(
              () => toast.push({ tone: "info", title: "Recovery key copied. Clear your clipboard once it is saved." }),
              () => setShown(true),
            );
          }}
        >
          Copy key
        </MiniButton>
      </div>
    </div>
  );
}
