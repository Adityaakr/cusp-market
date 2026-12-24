"use client";

/**
 * Tabbed code panel for the agents section, drawn from the design system: the hero input card's segmented tabs
 * (Badge "tab"), a white surface with the Border token, JetBrains Mono for the code only.
 */
import { useId, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { DotGridIcon } from "@/components/ui/Icons";
import { snippets } from "./snippets";
import styles from "./CodeTabs.module.css";

const tones = ["blue", "green", "yellow", "violet"] as const;

export function CodeTabs() {
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);
  const base = useId();
  const snippet = snippets[active];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: nothing to do */
    }
  };

  return (
    <div className={styles.panel}>
      <div className={styles.bar}>
        <div className={styles.tabs} role="tablist" aria-label="Ways to call CUSP">
          {snippets.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              id={`${base}-tab-${s.id}`}
              aria-selected={i === active}
              aria-controls={`${base}-panel`}
              className={styles.tab}
              onClick={() => setActive(i)}
            >
              <Badge variant="tab" tone={tones[i % tones.length]} active={i === active} icon={<DotGridIcon />}>
                {s.label}
              </Badge>
            </button>
          ))}
        </div>
        <span className={styles.meta}>
          <span className={styles.status}>{snippet.status}</span>
          <button type="button" className={styles.copy} onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </button>
        </span>
      </div>
      <pre id={`${base}-panel`} role="tabpanel" aria-labelledby={`${base}-tab-${snippet.id}`} className={styles.code}>
        <code>{snippet.code}</code>
      </pre>
    </div>
  );
}
