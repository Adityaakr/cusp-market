/**
 * Horizontal ticker matching the template's Ticker components: the items repeat
 * in an endless row moving left, with a 25% fade at both edges. `speed` is in
 * px per second. The track pauses on hover and, with reduced motion, does not move.
 * Duplicated copies are hidden from assistive tech, so each item is read once.
 */
import type { CSSProperties, ReactNode } from "react";
import styles from "./Ticker.module.css";

type TickerProps = {
  items: { key: string; node: ReactNode }[];
  /** Gap between items in px. */
  gap: number;
  /** Approximate distance travelled per second, in px. */
  speed: number;
  /** Estimated width of one full set of items, used to time the loop. */
  setWidth: number;
  label: string;
  className?: string;
};

export function Ticker({ items, gap, speed, setWidth, label, className }: TickerProps) {
  const duration = Math.max(8, Math.round((setWidth + items.length * gap) / speed));
  const style = { "--gap": `${gap}px`, "--duration": `${duration}s` } as CSSProperties;
  return (
    <div className={[styles.ticker, className].filter(Boolean).join(" ")} style={style}>
      <ul className={styles.track} aria-label={label}>
        {[0, 1, 2].map((copy) =>
          items.map((item) => (
            <li key={`${copy}-${item.key}`} className={styles.item} aria-hidden={copy > 0 ? true : undefined}>
              {item.node}
            </li>
          )),
        )}
      </ul>
    </div>
  );
}
