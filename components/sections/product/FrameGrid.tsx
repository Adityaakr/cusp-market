/**
 * The template's framed image panel: an italic caption bar over a grid of empty
 * rounded cells, with the image in the centre cell. Two layouts from the template:
 * - "steps" (How It Works): 15% side columns with short / tall / medium cells, and a
 *   centre column with a short cell, the image cell and another short cell.
 * - "examples" (Examples, Open Marketplace): 15% side columns with two equal cells,
 *   and a centre column with a 44px cell over a 252px image cell whose image sits
 *   flush with the bottom edge.
 * Every cell carries the four small corner brackets.
 */
import type { ReactNode } from "react";
import { CornerBrackets } from "@/components/ui/Card";
import styles from "./FrameGrid.module.css";

function Cell({ className, panel = true }: { className?: string; panel?: boolean }) {
  return (
    <div className={[styles.cell, className].filter(Boolean).join(" ")}>
      {panel ? <div className={styles.panel} /> : null}
      <CornerBrackets />
    </div>
  );
}

type FrameGridProps = {
  layout: "steps" | "examples";
  caption: ReactNode;
  children: ReactNode;
  className?: string;
};

export function FrameGrid({ layout, caption, children, className }: FrameGridProps) {
  const side =
    layout === "steps" ? (
      <>
        <Cell className={styles.sShort} />
        <Cell className={styles.sFill} />
        <Cell className={styles.sMedium} />
      </>
    ) : (
      <>
        <Cell className={styles.sFill} />
        <Cell className={styles.sFill} />
      </>
    );

  return (
    <div className={[styles.frame, styles[layout], className].filter(Boolean).join(" ")}>
      <div className={styles.caption}>
        <p className={styles.captionText}>{caption}</p>
        <CornerBrackets />
      </div>
      <div className={styles.grid}>
        <CornerBrackets />
        <div className={`${styles.col} ${styles.side}`} aria-hidden="true">
          {side}
        </div>
        <div className={`${styles.col} ${styles.center}`}>
          <Cell className={styles.cTop} />
          <div className={styles.imageCell}>
            <div className={styles.image}>{children}</div>
            <CornerBrackets />
          </div>
          {layout === "steps" ? <Cell className={styles.cBottom} /> : null}
        </div>
        <div className={`${styles.col} ${styles.side} ${styles.last}`} aria-hidden="true">
          {side}
        </div>
      </div>
    </div>
  );
}
