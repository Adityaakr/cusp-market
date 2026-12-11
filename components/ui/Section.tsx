/**
 * Section shell used by every home-page section.
 * Gives the anchor id, the template's section padding (120px 40px desktop),
 * the template's 1px edge lines, and a centred content column.
 */
import type { ReactNode } from "react";
import styles from "./Section.module.css";

type SectionProps = {
  id: string;
  /** Accessible name for the landmark, e.g. "Pricing". */
  label: string;
  children?: ReactNode;
  /** Remove default padding (for full-bleed sections like the hero). */
  bare?: boolean;
  /** Which 1px edge lines the template draws on this section. */
  lines?: "top" | "bottom" | "both" | "all" | "none";
  className?: string;
  innerClassName?: string;
};

export function Section({
  id,
  label,
  children,
  bare = false,
  lines = "top",
  className,
  innerClassName,
}: SectionProps) {
  return (
    <section
      id={id}
      aria-label={label}
      className={[
        styles.section,
        bare ? "" : styles.padded,
        lines === "none" ? "" : styles.lines,
        lines === "top" || lines === "both" || lines === "all" ? styles.lineTop : "",
        lines === "bottom" || lines === "both" || lines === "all" ? styles.lineBottom : "",
        lines === "all" ? styles.lineSides : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className={[styles.inner, innerClassName].filter(Boolean).join(" ")}>{children}</div>
    </section>
  );
}
