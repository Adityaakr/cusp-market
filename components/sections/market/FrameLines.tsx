/**
 * The template's per-section "Vertical grid lines" layer: two 1px lines inset
 * 11px from the edges of a 1440px column, with a plus star at each corner.
 * Place inside a section whose content wrapper is position: static
 * (see `frame.module.css`), so the layer covers the whole section.
 */
import { PlusStarIcon } from "@/components/ui/Icons";
import styles from "./frame.module.css";

export function FrameLines({ stars = true }: { stars?: boolean }) {
  return (
    <span className={styles.layer} aria-hidden="true">
      <span className={`${styles.line} ${styles.left}`} />
      <span className={`${styles.line} ${styles.right}`} />
      {stars ? (
        <>
          <PlusStarIcon className={`${styles.star} ${styles.tl}`} />
          <PlusStarIcon className={`${styles.star} ${styles.tr}`} />
          <PlusStarIcon className={`${styles.star} ${styles.bl}`} />
          <PlusStarIcon className={`${styles.star} ${styles.br}`} />
        </>
      ) : null}
    </span>
  );
}
