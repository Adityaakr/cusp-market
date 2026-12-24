/** A home section header: the split label (S01 and the section name), the title on the left, the lede on the right. */
import type { ReactNode } from "react";
import styles from "./shell.module.css";

export function SectionHead({
  id,
  split,
  label,
  title,
  lede,
}: {
  id: string;
  split: string;
  label: string;
  title: ReactNode;
  lede?: ReactNode;
}) {
  return (
    <div className={styles.head}>
      <div>
        <p className={styles.label}>
          <span className={styles.split}>{split}</span>
          {label}
        </p>
        <h2 id={id} className={styles.title}>
          {title}
        </h2>
      </div>
      {lede ? <p className={styles.lede}>{lede}</p> : null}
    </div>
  );
}
