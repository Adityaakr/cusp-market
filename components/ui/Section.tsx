/**
 * Section shell used by every home-page section.
 * Gives the anchor id, the template's section padding (120px 40px desktop),
 * the 1.5px top border, and a centred content column.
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
  borderTop?: boolean;
  className?: string;
  innerClassName?: string;
};

export function Section({
  id,
  label,
  children,
  bare = false,
  borderTop = true,
  className,
  innerClassName,
}: SectionProps) {
  return (
    <section
      id={id}
      aria-label={label}
      className={[styles.section, bare ? "" : styles.padded, borderTop ? styles.borderTop : "", className]
        .filter(Boolean)
        .join(" ")}
    >
      <div className={[styles.inner, innerClassName].filter(Boolean).join(" ")}>{children}</div>
    </section>
  );
}
