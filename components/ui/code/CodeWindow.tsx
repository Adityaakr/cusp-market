"use client";

/**
 * A code window for samples on the site and in the docs: text tabs (one per sample), a one-line caption, a copy button
 * with a copied state, line numbers, syntax highlighting in the light theme and optional marked (changed) lines. Long lines scroll sideways inside the
 * window; the page never scrolls.
 */
import { useState } from "react";
import { highlightLine } from "./highlight";
import styles from "./CodeWindow.module.css";

export type CodeSample = {
  id: string;
  label: string;
  lang: string;
  code: string;
  caption?: string;
  /** 1-based line numbers to mark as the changed lines. */
  mark?: number[];
};

export function CodeWindow({
  samples,
  title,
  lineNumbers = true,
  className,
}: {
  samples: CodeSample[];
  title?: string;
  lineNumbers?: boolean;
  className?: string;
}) {
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);
  const sample = samples[active] ?? samples[0]!;
  const lines = sample.code.replace(/\n$/, "").split("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sample.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard refused: the code stays selectable */
    }
  };

  return (
    <div className={[styles.window, className].filter(Boolean).join(" ")}>
      <div className={styles.bar}>
        {samples.length > 1 ? (
          <div className={styles.tabs} role="tablist" aria-label={title ?? "Code samples"}>
            {samples.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={i === active}
                className={styles.tab}
                onClick={() => {
                  setActive(i);
                  setCopied(false);
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : (
          <span className={styles.name}>{title ?? sample.label}</span>
        )}
        <button type="button" className={styles.copy} onClick={copy} data-copied={copied || undefined} aria-live="polite">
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
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {sample.caption ? <p className={styles.caption}>{sample.caption}</p> : null}
      <div className={styles.scroll} role={samples.length > 1 ? "tabpanel" : undefined} tabIndex={0}>
        <pre className={styles.pre} data-lines={lineNumbers || undefined}>
          <code>
            {lines.map((line, i) => (
              <span key={i} className={styles.line} data-mark={sample.mark?.includes(i + 1) || undefined}>
                {lineNumbers ? (
                  <span className={styles.num} aria-hidden="true">
                    {i + 1}
                  </span>
                ) : null}
                <span className={styles.text}>
                  {line === ""
                    ? "\n"
                    : highlightLine(line, sample.lang).map((t, j) =>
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
