"use client";

import { SOURCE_LABEL, type FactSource } from "@/lib/cusp/trust";
import { cx } from "../ui";
import styles from "./Providers.module.css";

const SHORT: Record<FactSource, string> = { program: "on chain", attestor: "measured", provider: "self-reported", registry: "8004 · CUSP", open: "8004 · open" };

/** A small chip that says where a number comes from. */
export function SourceTag({ source, compact, dot }: { source: FactSource; compact?: boolean; dot?: boolean }) {
  if (dot) {
    return (
      <span className={cx(styles.sourceOnlyDot, styles[`source_${source}`])} title={SOURCE_LABEL[source]} aria-label={SOURCE_LABEL[source]} role="img">
        <span className={styles.sourceDot} />
      </span>
    );
  }
  return (
    <span className={cx(styles.source, styles[`source_${source}`], compact && styles.sourceCompact)} title={SOURCE_LABEL[source]}>
      <span className={styles.sourceDot} aria-hidden="true" />
      {compact ? SHORT[source] : SOURCE_LABEL[source]}
    </span>
  );
}

export function SourceLegend() {
  return (
    <div className={styles.legend} aria-label="Where each number comes from">
      <SourceTag source="program" />
      <SourceTag source="attestor" />
      <SourceTag source="provider" />
    </div>
  );
}
