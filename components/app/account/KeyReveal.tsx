"use client";

/** A new API key, shown once: the key and nothing else, with a Copy button. The shell line lives with the samples. */
import { useState } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { MiniButton } from "../ui";
import styles from "./Account.module.css";

export function KeyReveal({ created, onDone }: { created: ApiNewKey; onDone?: () => void }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard refused: the key stays selectable */
    }
  }
  return (
    <div className={styles.reveal} role="status">
      <p className={styles.revealName}>{created.name}</p>
      <div className={styles.revealBox}>
        <code>{created.key}</code>
        <button type="button" className={styles.revealCopy} onClick={() => void copy()} data-copied={copied || undefined} aria-label={copied ? "Copied" : "Copy the API key"}>
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <p className={styles.revealNote}>Shown once. Store it now: CUSP keeps only a hash of it, so it cannot be shown again.</p>
      {onDone ? (
        <div>
          <MiniButton onClick={onDone}>I have stored it</MiniButton>
        </div>
      ) : null}
    </div>
  );
}
