"use client";

/**
 * Final CTA background (Framer component Nl0qDHEcm, "Bg"): a 15-column line
 * grid at 70% opacity with plus stars on every intersection (fade in: 2s
 * ease-out-expo after 0.6s), and coloured pixel icons placed on the template's
 * 1200px desktop frame. Tablet keeps every other line and four icons; phone
 * hides the grid.
 */
import { motion } from "motion/react";
import { PlusStarIcon } from "@/components/ui/Icons";
import { tweenStars } from "../market/motion";
import { PixelIcon, type PixelShape } from "../market/PixelIcon";
import styles from "./FinalCta.module.css";

const COLS = 14; // 15 vertical lines
const ROW_GAP = 86.29; // 8 horizontal lines, 604px apart end to end
const ROWS = 6; // lines at 86, 173, ... inside the 517px frame (the first is hidden)

/** Shape and x, y on the 1200px frame; `tablet` places it 40px from an edge instead. */
const icons: { shape: PixelShape; x: number; y: number; tablet?: "left" | "right" }[] = [
  { shape: "yellow", x: 449, y: 25 },
  { shape: "green", x: 208, y: 112, tablet: "left" },
  { shape: "violetX", x: 964, y: 112, tablet: "right" },
  { shape: "violet", x: 124, y: 368, tablet: "left" },
  { shape: "greenPlus", x: 1048, y: 370, tablet: "right" },
];

const dots: [number, number][] = [
  [213, 42],
  [130, 130],
  [47, 300],
  [816, 118],
  [1064, 44],
];

export function FinalCtaGrid() {
  const xs = Array.from({ length: COLS + 1 }, (_, i) => i);
  const ys = Array.from({ length: ROWS + 1 }, (_, j) => (j + 1) * ROW_GAP);
  return (
    <div className={styles.grid} aria-hidden="true">
      <div className={styles.lines}>
        <div className={styles.vertical}>
          {xs.map((i) => (
            <span
              key={`v${i}`}
              className={[styles.v, i % 2 === 1 ? styles.odd : ""].filter(Boolean).join(" ")}
              style={{ left: `${(i / COLS) * 100}%` }}
            />
          ))}
          <motion.div
            className={styles.stars}
            initial={{ opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true }}
            transition={tweenStars}
          >
            {ys.flatMap((y) =>
              xs.map((i) => (
                <PlusStarIcon
                  key={`${i}-${y}`}
                  className={[styles.star, i % 2 === 1 ? styles.odd : ""].filter(Boolean).join(" ")}
                  style={{ left: `${(i / COLS) * 100}%`, top: y }}
                />
              )),
            )}
          </motion.div>
        </div>
        {ys.map((y) => (
          <span key={`h${y}`} className={styles.h} style={{ top: y }} />
        ))}
      </div>
      <div className={styles.pixels}>
        {dots.map(([x, y]) => (
          <span key={`${x}-${y}`} className={styles.dot} style={{ left: `${(x / 1200) * 100}%`, top: y }} />
        ))}
        {icons.map((icon) => (
          <PixelIcon
            key={`${icon.x}-${icon.y}`}
            shape={icon.shape}
            className={[styles.icon, icon.tablet ? styles[`tablet-${icon.tablet}`] : styles.desktopOnly].join(" ")}
            style={{ left: `${(icon.x / 1200) * 100}%`, top: icon.y }}
          />
        ))}
      </div>
    </div>
  );
}
