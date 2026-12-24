"use client";

/**
 * A code panel for the app: a ruled bar with a file or terminal label and its icon, highlighted lines with numbers,
 * and a copy button that says Copied. `tabs` replaces the label (CodeTabs.tsx) and `note` is one line above the code. `secret` is shown masked unless revealed, and is always copied in full.
 */
import { useState, type ReactNode } from "react";
import { highlightLine } from "@/components/ui/code/highlight";
import styles from "./CodePanel.module.css";

export type PanelKind = "terminal" | "file" | "prompt";

export function maskSecret(secret: string): string {
  return secret.length > 12 ? `${secret.slice(0, 12)}${"•".repeat(12)}` : secret;
}

function Icon({ kind }: { kind: PanelKind }) {
  if (kind === "terminal")
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" stroke="currentColor" strokeWidth="1.2" />
        <path d="M4.5 6.5 6.5 8l-2 1.5M8 10h3.5" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  if (kind === "prompt")
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.5 3h11v7.5H7L4 13v-2.5H2.5z" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export function CodePanel({ kind, label, lang, code, secret, reveal = false, wrap = false, note, tabs, panelId, labelledBy }: { kind: PanelKind; label: string; lang: string; code: string; secret?: string | null; reveal?: boolean; wrap?: boolean; note?: string; tabs?: ReactNode; panelId?: string; labelledBy?: string }) {
  const [done, setDone] = useState<string | null>(null);
  const copied = done === code;
  const shown = secret && !reveal ? code.split(secret).join(maskSecret(secret)) : code;
  const lines = shown.replace(/\n$/, "").split("\n");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setDone(code);
      window.setTimeout(() => setDone(null), 1600);
    } catch {
      /* clipboard refused: the text stays selectable */
    }
  }

  return (
    <div className={styles.panel}>
      <div className={styles.bar}>
        {tabs ?? (
          <span className={styles.name}>
            <Icon kind={kind} />
            {label}
          </span>
        )}
        <button type="button" className={styles.copy} onClick={() => void copy()} data-copied={copied || undefined} aria-label={copied ? "Copied" : `Copy ${label}`}>
          {copied ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="5" y="5" width="8.5" height="8.5" stroke="currentColor" strokeWidth="1.3" />
              <path d="M10.5 3H2.5v8" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          )}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      {note ? <p className={styles.note}>{note}</p> : null}
      <div className={styles.scroll} tabIndex={0} id={panelId} role={tabs ? "tabpanel" : "region"} aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : `${label} code`}>
        <pre className={styles.pre} data-wrap={wrap || undefined}>
          <code>
            {lines.map((line, i) => (
              <span key={i} className={styles.line}>
                {kind !== "prompt" ? (
                  <span className={styles.num} aria-hidden="true">
                    {i + 1}
                  </span>
                ) : null}
                <span className={styles.text}>
                  {line === ""
                    ? "\n"
                    : kind === "prompt"
                      ? line
                      : highlightLine(line, lang).map((t, j) =>
                          t.kind === "plain" ? (
                            t.text
                          ) : (
                            <span key={j} className={styles[t.kind]}>
                              {t.text}
                            </span>
                          ),
                        )}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}
