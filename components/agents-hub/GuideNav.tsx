"use client";

/** "On this page" for the agent guides: a list beside the content, or a menu above it when there is no room. */
import { useRef } from "react";
import { useSectionInView } from "@/components/pages/docs/DocsToc";
import styles from "./Guide.module.css";

export function GuideNav({ items }: { items: { id: string; label: string }[] }) {
  const active = useSectionInView(items);
  const menu = useRef<HTMLDetailsElement>(null);
  const list = (
    <ul>
      {items.map((t) => (
        <li key={t.id}>
          <a href={`#${t.id}`} aria-current={active === t.id ? "location" : undefined} onClick={() => menu.current?.removeAttribute("open")}>
            {t.label}
          </a>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <nav className={styles.nav} aria-label="On this page">
        <p>On this page</p>
        {list}
      </nav>
      <details ref={menu} className={styles.menu}>
        <summary>On this page</summary>
        <nav aria-label="On this page">{list}</nav>
      </details>
    </>
  );
}
