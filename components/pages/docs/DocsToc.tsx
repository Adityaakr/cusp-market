"use client";

/** "On this page": the article's sections, with the one in view marked by a red rule as you scroll. */
import { useEffect, useState } from "react";
import styles from "./Docs.module.css";

/** The id of the section being read, for any "On this page" list. */
export function useSectionInView(items: { id: string }[]): string {
  const [active, setActive] = useState(items[0]?.id ?? "");
  useEffect(() => {
    if (items.length === 0) return;
    const els = items.map((t) => document.getElementById(t.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items]);
  return active;
}

export function DocsToc({ items }: { items: { id: string; label: string }[] }) {
  const active = useSectionInView(items);
  if (items.length < 2) return null;
  return (
    <nav className={styles.toc} aria-label="On this page">
      <p className={styles.tocLabel}>On this page</p>
      <ul>
        {items.map((t) => (
          <li key={t.id}>
            <a href={`#${t.id}`} aria-current={active === t.id ? "location" : undefined}>
              {t.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
