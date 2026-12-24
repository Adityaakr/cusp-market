/**
 * Decoration shared by the product sections (How It Works, Results, Examples,
 * Integrations, Open Marketplace): the template's "Vertical grid lines" frame.
 * Two 1px edge lines 11px in from the sides, capped at 1440px, with a
 * four-point star at each corner of the section (template offsets: left 4px,
 * right 3px, about 8-9px outside the top and bottom edges).
 */
import { EdgeLines } from "@/components/layout/EdgeLines";
import { PlusStarIcon } from "@/components/ui/Icons";
import styles from "./SectionFrame.module.css";

/** Class for <Section innerClassName> so the frame spans the whole section. */
export const sectionFrameInner = styles.inner;

export function SectionFrame({ stars = true }: { stars?: boolean }) {
  return (
    <div className={styles.frame} aria-hidden="true">
      <EdgeLines />
      {stars ? (
        <>
          <PlusStarIcon className={`${styles.star} ${styles.tl}`} />
          <PlusStarIcon className={`${styles.star} ${styles.tr}`} />
          <PlusStarIcon className={`${styles.star} ${styles.bl}`} />
          <PlusStarIcon className={`${styles.star} ${styles.br}`} />
        </>
      ) : null}
    </div>
  );
}
