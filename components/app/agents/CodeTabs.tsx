"use client";

/**
 * Tabbed code for the app: one panel, a tab per language or tool. The pick is remembered with the site's and the docs'
 * code windows (components/developers/tab-memory.ts). Arrow keys, Home and End move between tabs.
 */
import { useId, type KeyboardEvent } from "react";
import { rememberTab, useRememberedTab } from "@/components/developers/tab-memory";
import { CodePanel, type PanelKind } from "./CodePanel";
import styles from "./CodePanel.module.css";

export type CodeTab = { label: string; kind: PanelKind; lang: string; code: string; note?: string; wrap?: boolean };

export function TabRow({ labels, label, panelId, className, tabClassName }: { labels: string[]; label: string; panelId: string; className?: string; tabClassName?: string }) {
  const active = useRememberedTab(labels);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = labels.length;
    const to = { ArrowRight: (active + 1) % n, ArrowLeft: (active - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    rememberTab(labels[to]!);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };
  return (
    <div className={className} role="tablist" aria-label={label} onKeyDown={onKey}>
      {labels.map((l, i) => (
        <button key={l} type="button" role="tab" id={`${panelId}-${i}`} aria-selected={i === active} aria-controls={panelId} tabIndex={i === active ? 0 : -1} className={tabClassName} onClick={() => rememberTab(l)}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function CodeTabs({ tabs, label }: { tabs: CodeTab[]; label: string }) {
  const id = useId();
  const labels = tabs.map((t) => t.label);
  const active = useRememberedTab(labels);
  const t = tabs[active] ?? tabs[0]!;
  return (
    <CodePanel
      kind={t.kind}
      label={t.label}
      lang={t.lang}
      code={t.code}
      wrap={t.wrap}
      note={t.note}
      panelId={id}
      labelledBy={`${id}-${active}`}
      tabs={<TabRow labels={labels} label={label} panelId={id} className={styles.tabs} tabClassName={styles.tab} />}
    />
  );
}
