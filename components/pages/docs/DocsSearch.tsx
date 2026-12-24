"use client";

/**
 * Docs search over every heading, paragraph and table. "/" or Cmd/Ctrl+K focuses it; arrow keys move through results
 * and Enter opens one. The index (/docs/search.json) loads the first time the box is used.
 */
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SearchEntry } from "./search-index";
import styles from "./Docs.module.css";

let index: Promise<SearchEntry[]> | null = null;
const loadIndex = () =>
  (index ??= fetch("/docs/search.json").then((r) => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json() as Promise<SearchEntry[]>;
  }));

/** Every word must appear. A title hit outranks a text hit, and a title that starts with the query comes first. */
export function rankEntries(entries: SearchEntry[], q: string): SearchEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .flatMap((e) => {
      const title = e.title.toLowerCase();
      const text = e.text.toLowerCase();
      if (!words.every((w) => title.includes(w) || text.includes(w))) return [];
      return [{ e, score: words.reduce((n, w) => n + (title.includes(w) ? 4 : 0) + (text.includes(w) ? 1 : 0), title.startsWith(words[0]!) ? 3 : 0) }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((r) => r.e);
}

/** The words around the first match, with the match marked. */
function Snippet({ text, q }: { text: string; q: string }) {
  const w = q.trim().toLowerCase().split(/\s+/)[0] ?? "";
  const at = text.toLowerCase().indexOf(w);
  if (!w || at < 0) return text ? `${text.slice(0, 80)}${text.length > 80 ? "…" : ""}` : null;
  const from = Math.max(0, at - 30);
  return (
    <>
      {from > 0 ? "…" : ""}
      {text.slice(from, at)}
      <mark>{text.slice(at, at + w.length)}</mark>
      {text.slice(at + w.length, at + w.length + 50)}
      {at + w.length + 50 < text.length ? "…" : ""}
    </>
  );
}

export function DocsSearch() {
  const id = useId();
  const [entries, setEntries] = useState<SearchEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const load = () => {
    if (entries) return;
    setFailed(false);
    loadIndex().then(setEntries, () => {
      index = null;
      setFailed(true);
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /input|textarea|select/i.test((e.target as HTMLElement)?.tagName ?? "");
      // The page holds two boxes, one per layout; only the one on screen answers.
      if (!ref.current?.offsetParent) return;
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        ref.current.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useMemo(() => rankEntries(entries ?? [], q), [q, entries]);
  const open = q.trim() !== "";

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
        aria-controls={`${id}-results`}
        aria-expanded={open}
        aria-activedescendant={open && results[i] ? `${id}-${i}` : undefined}
        aria-autocomplete="list"
        role="combobox"
        autoComplete="off"
        onFocus={load}
        onChange={(e) => {
          load();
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
      {open ? (
        <ul id={`${id}-results`} className={styles.results} role="listbox" aria-label="Results">
          {results.length === 0 ? (
            <li className={styles.noResult}>{failed ? "Search did not load. Type again to retry." : !entries ? "Loading…" : `Nothing matches “${q}”.`}</li>
          ) : (
            results.map((r, n) => (
              <li key={r.href} id={`${id}-${n}`} role="option" aria-selected={n === i}>
                <a href={r.href} tabIndex={-1} onMouseEnter={() => setI(n)} onClick={() => setQ("")}>
                  <span>{r.title}</span>
                  <small>
                    {r.page}: <Snippet text={r.text} q={q} />
                  </small>
                </a>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
