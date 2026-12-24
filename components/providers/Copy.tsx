"use client";

/** One command or prompt in a titled strip with a Copy button. The text stays selectable if the clipboard is refused. */
import { useState } from "react";
import styles from "./Copy.module.css";

export function Copy({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard refused: the text stays selectable */
    }
  };
  return (
    <div className={styles.box}>
      <div className={styles.bar}>
        <span>{label}</span>
        <button type="button" className={styles.copy} onClick={copy} aria-label={copied ? "Copied" : `Copy: ${label}`} data-copied={copied || undefined}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className={styles.code}>
        <code>{text}</code>
      </pre>
    </div>
  );
}
