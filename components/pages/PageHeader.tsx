/**
 * Inner-page header: a mono section label, the page title in the display face and a lede, over a hairline. Flat paper,
 * no background art; the page's own content carries it.
 */
import type { ReactNode } from "react";
import styles from "./PageHeader.module.css";

export function PageHeader({ label, title, description, aside }: { label: string; title: string; description: string; aside?: ReactNode }) {
  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <div>
          <p className={styles.label}>{label}</p>
          <h1 id="page-title" className={styles.title}>
            {title}
          </h1>
          <p className={styles.lede}>{description}</p>
        </div>
        {aside ? <div className={styles.aside}>{aside}</div> : null}
      </div>
    </header>
  );
}

/** Page body: the shared container with the section rhythm below the header. */
export function PageBody({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className={styles.sheet}>
      <div className={`${styles.body} ${narrow ? styles.narrow : ""}`}>{children}</div>
    </div>
  );
}
