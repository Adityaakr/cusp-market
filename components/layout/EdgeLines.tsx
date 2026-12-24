/**
 * The template's "vertical fixed lines": two 1px lines inset 11px from the
 * viewport edges. Place inside a position:relative container.
 */
import styles from "./EdgeLines.module.css";

export function EdgeLines({ className }: { className?: string }) {
  return (
    <span className={[styles.lines, className].filter(Boolean).join(" ")} aria-hidden="true">
      <span className={styles.left} />
      <span className={styles.right} />
    </span>
  );
}
