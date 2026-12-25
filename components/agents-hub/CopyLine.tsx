"use client";

/** Text to copy: one line in a raised strip (CopyLine), or a command inside a table cell (CopyCode). */
import { useState } from "react";
import { CopyIcon } from "@/components/ui/code/CodeWindow";
import styles from "./CopyLine.module.css";

function useCopy(text: string) {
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
  return { copied, copy };
}

/** `stacked`: the label and the button above the line, for a narrow card. */
export function CopyLine({ line, label, stacked = false }: { line: string; label: string; stacked?: boolean }) {
  const { copied, copy } = useCopy(line);
  return (
    <div className={styles.line} data-stacked={stacked || undefined}>
      <span className={styles.label}>{label}</span>
      <code className={styles.text}>{line}</code>
      <button type="button" className={styles.copy} onClick={copy} data-copied={copied || undefined} aria-live="polite" aria-label={copied ? "Copied" : `Copy: ${label}`}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function CopyCode({ code }: { code: string }) {
  const { copied, copy } = useCopy(code);
  return (
    <span className={styles.cell}>
      <code>{code}</code>
      <button type="button" onClick={copy} data-copied={copied || undefined} aria-label={copied ? "Copied" : `Copy ${code}`}>
        <CopyIcon done={copied} />
      </button>
    </span>
  );
}
