"use client";

/**
 * Decorative hero grid: edge lines, a 14-column line grid with stars at each
 * intersection (stars fade in: 2s ease-out-expo, 0.6s delay), and the grey
 * "pixel" clusters. Positions follow the template's desktop layout (1200px frame).
 */
import { motion } from "motion/react";
import { PlusStarIcon } from "@/components/ui/Icons";
import styles from "./Hero.module.css";

const COLS = 14;
const ROWS = 6; // 7 horizontal lines, 86.33px apart, from y=65 to y=583

/** Pixel clusters: [x on a 1200px frame, y, cells as [col,row] on an 8px grid with 2px gaps]. */
const clusters: { x: number; y: number; cells: [number, number][] }[] = [
  { x: 213, y: 107, cells: [[0, 0]] },
  { x: 130, y: 195, cells: [[0, 0]] },
  { x: 47, y: 365, cells: [[0, 0]] },
  { x: 816, y: 181, cells: [[0, 0]] },
  { x: 1064, y: 106, cells: [[0, 0]] },
  { x: 1144, y: 620, cells: [[0, 0]] },
  { x: 449, y: 90, cells: [[0, 0], [1, 1], [2, 1], [3, 1], [1, 2], [2, 2], [1, 3]] },
  { x: 208, y: 177, cells: [[0, 0], [1, 1], [2, 1], [3, 0], [0, 2], [2, 2], [3, 3], [1, 3]] },
  { x: 964, y: 177, cells: [[0, 0], [2, 0], [1, 1], [2, 1], [3, 2], [0, 2], [1, 3], [3, 3]] },
  { x: 124, y: 433, cells: [[1, 0], [0, 1], [1, 1], [2, 1], [3, 2], [0, 2], [1, 3], [2, 3]] },
  { x: 1048, y: 433, cells: [[2, 0], [1, 1], [2, 1], [3, 1], [0, 2], [3, 2], [1, 3], [2, 3]] },
];

export function HeroGrid() {
  const xs = Array.from({ length: COLS + 1 }, (_, i) => (i / COLS) * 100);
  const ys = Array.from({ length: ROWS + 1 }, (_, j) => (j / ROWS) * 100);
  return (
    <div className={styles.gridLayer} aria-hidden="true">
      <div className={styles.grid}>
        {xs.map((x) => (
          <span key={`v${x}`} className={styles.gridV} style={{ left: `${x}%` }} />
        ))}
        {ys.map((y) => (
          <span key={`h${y}`} className={styles.gridH} style={{ top: `${y}%` }} />
        ))}
        <motion.div
          className={styles.stars}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ type: "tween", ease: [0.16, 1, 0.3, 1], duration: 2, delay: 0.6 }}
        >
          {ys.flatMap((y) =>
            xs.map((x) => (
              <PlusStarIcon key={`${x}-${y}`} className={styles.star} style={{ left: `${x}%`, top: `${y}%` }} />
            )),
          )}
        </motion.div>
      </div>
      <div className={styles.pixels}>
        {clusters.map((c) => (
          <span
            key={`${c.x}-${c.y}`}
            className={styles.cluster}
            style={{ left: `${(c.x / 1200) * 100}%`, top: c.y }}
          >
            {c.cells.map(([cx, cy]) => (
              <span key={`${cx}-${cy}`} className={styles.pixel} style={{ left: cx * 10, top: cy * 10 }} />
            ))}
          </span>
        ))}
      </div>
    </div>
  );
}
