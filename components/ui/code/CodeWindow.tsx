"use client";

/**
 * A code window for samples on the site and in the docs: text tabs (one per sample), a one-line caption, a copy button
 * with a copied state, line numbers, syntax highlighting in the light theme and optional marked (changed) lines. The
 * tab a reader picks is remembered across windows, pages and visits (components/developers/tab-memory.ts). Arrow keys,
 * Home and End move between tabs. Long lines scroll sideways inside the window; the page never scrolls.
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { rememberTab, useRememberedTab } from "@/components/developers/tab-memory";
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
  /** Wrap long lines instead of scrolling: prompts and other prose. */
  wrap?: boolean;
};

export function CopyIcon({ done }: { done: boolean }) {
  return done ? (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  ) : (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5" y="5" width="8.5" height="8.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10.5 3H2.5v8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function CodeWindow({
  samples,
  title,
  lineNumbers = true,
  fit = false,
  footer,
  className,
}: {
  samples: CodeSample[];
  title?: string;
  lineNumbers?: boolean;
  /** Nothing scrolls sideways: long lines wrap, and so do the tabs. */
  fit?: boolean;
  /** A slim strip under the code, on every tab: a result line, say. */
  footer?: ReactNode;
  className?: string;
}) {
  const id = useId();
  const active = useRememberedTab(samples.map((s) => s.label));
  const [copied, setCopied] = useState<string | null>(null);
  const sample = samples[active] ?? samples[0]!;
  const lines = sample.code.replace(/\n$/, "").split("\n");
  const wrap = fit || sample.wrap;
  const numbered = lineNumbers && !wrap;
  const tabbed = samples.length > 1;

  /** Switch every window to this tab, and keep the one under the pointer where it is while others change height. */
  const select = (i: number, el: HTMLElement) => {
    const before = el.getBoundingClientRect().top;
    flushSync(() => rememberTab(samples[i]!.label));
    const moved = el.getBoundingClientRect().top - before;
    if (Math.abs(moved) > 1) window.scrollBy({ top: moved, behavior: "instant" });
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = samples.length;
    const to = { ArrowRight: (active + 1) % n, ArrowLeft: (active - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const tab = e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[to];
    if (!tab) return;
    select(to, tab);
    tab.focus({ preventScroll: true });
    tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sample.code);
      setCopied(sample.id);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      /* clipboard refused: the code stays selectable */
    }
  };
  const done = copied === sample.id;

  return (
    <div className={[styles.window, className].filter(Boolean).join(" ")}>
      <div className={styles.bar}>
        {tabbed ? (
          <div className={styles.tabs} data-fit={fit || undefined} role="tablist" aria-label={title ?? "Code samples"} onKeyDown={onKey}>
            {samples.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                id={`${id}-t${i}`}
                aria-selected={i === active}
                aria-controls={`${id}-p`}
                tabIndex={i === active ? 0 : -1}
                className={styles.tab}
                onClick={(e) => select(i, e.currentTarget)}
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : (
          <span className={styles.name}>{title ?? sample.label}</span>
        )}
        <button type="button" className={styles.copy} onClick={copy} data-copied={done || undefined} aria-label={done ? "Copied" : `Copy ${sample.label}`}>
          <CopyIcon done={done} />
          <span aria-live="polite">{done ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <div id={`${id}-p`} role={tabbed ? "tabpanel" : undefined} aria-labelledby={tabbed ? `${id}-t${active}` : undefined}>
        {sample.caption ? <p className={styles.caption}>{sample.caption}</p> : null}
        <div className={styles.scroll} tabIndex={0} role="region" aria-label={`${sample.label} code`}>
          <pre className={styles.pre} data-lines={numbered || undefined} data-wrap={wrap || undefined}>
            <code>
              {lines.map((line, i) => (
                <span key={i} className={styles.line} data-mark={sample.mark?.includes(i + 1) || undefined}>
                  {numbered ? (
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
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </div>
    </div>
  );
}
