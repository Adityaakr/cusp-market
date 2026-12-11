"use client";

/**
 * Renders a fixed-size mockup (designed at `width` x `height` px) scaled to fit
 * its parent: "contain" keeps it whole, "width" fills the width and lets the
 * bottom crop (the template's Examples images sit flush with the cell bottom).
 * The template showed these mockups as PNGs; drawing them in HTML keeps the text
 * real, sharp at any zoom and readable by screen readers.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import styles from "./ScaleToFit.module.css";

type ScaleToFitProps = {
  width: number;
  height: number;
  fit?: "contain" | "width";
  /** Upper bound for the scale factor. */
  max?: number;
  align?: "center" | "bottom";
  children: ReactNode;
  className?: string;
};

export function ScaleToFit({
  width,
  height,
  fit = "contain",
  max = 1.25,
  align = "center",
  children,
  className,
}: ScaleToFitProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const sx = w / width;
      const sy = h > 0 ? h / height : sx;
      setScale(Math.min(max, fit === "width" ? sx : Math.min(sx, sy)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, height, fit, max]);

  return (
    <div ref={ref} className={[styles.box, styles[align], className].filter(Boolean).join(" ")}>
      <div
        className={styles.stage}
        style={{
          width,
          height,
          transform: `scale(${scale})`,
          opacity: scale ? 1 : 0,
        }}
      >
        {children}
      </div>
    </div>
  );
}
