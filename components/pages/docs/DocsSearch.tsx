"use client";

/**
 * Docs search: filters every page's title, description and section headings as you type. "/" or Cmd/Ctrl+K focuses it;
 * arrow keys move through results and Enter opens one. Works over the static docs content, no server.
 */
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./Docs.module.css";

export type SearchEntry = { href: string; page: string; title: string; text: string };

export function DocsSearch({ entries }: { entries: SearchEntry[] }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /input|textarea|select/i.test((e.target as HTMLElement)?.tagName ?? "");
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    return entries
      .map((e) => ({ e, score: (e.title.toLowerCase().includes(t) ? 2 : 0) + (e.text.toLowerCase().includes(t) ? 1 : 0) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((r) => r.e);
  }, [q, entries]);

  return (
    <div className={styles.search}>
      <svg className={styles.searchIcon} width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <input
        ref={ref}
        type="search"
        value={q}
        placeholder="Search docs"
        aria-label="Search docs"
        aria-controls="docs-results"
        aria-expanded={results.length > 0}
        role="combobox"
        onChange={(e) => {
          setQ(e.target.value);
          setI(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setI((v) => Math.min(v + 1, results.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setI((v) => Math.max(v - 1, 0));
          } else if (e.key === "Enter" && results[i]) {
            router.push(results[i].href);
            setQ("");
          } else if (e.key === "Escape") setQ("");
        }}
      />
      <kbd className={styles.kbd}>/</kbd>
      {q.trim() ? (
        <ul id="docs-results" className={styles.results} role="listbox">
          {results.length === 0 ? (
            <li className={styles.noResult}>Nothing matches “{q}”.</li>
          ) : (
            results.map((r, n) => (
              <li key={r.href} role="option" aria-selected={n === i}>
                <a href={r.href} onMouseEnter={() => setI(n)} onClick={() => setQ("")}>
                  <span>{r.title}</span>
                  <small>{r.page}</small>
                </a>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
