"use client";

/**
 * The one line an agent needs, in a single raised strip with a Copy button. The line stays selectable when the
 * clipboard is refused.
 */
import { useState } from "react";
import styles from "./AgentsHub.module.css";

export function CopyLine({ line, label }: { line: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard refused: the line stays selectable */
    }
  };
  return (
    <div className={styles.line}>
      <span className={styles.lineLabel}>{label}</span>
      <code className={styles.lineText}>{line}</code>
      <button type="button" className={styles.lineCopy} onClick={copy} data-copied={copied || undefined} aria-live="polite" aria-label={copied ? "Copied" : `Copy: ${label}`}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
