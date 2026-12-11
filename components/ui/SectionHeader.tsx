/**
 * Section Header (Framer component qf2zp_wRz).
 * "[ eyebrow ]" in Subtitle style, an H2 (or H3) heading and a Body 18 description.
 * Appears in view: eyebrow at 0s, heading and description at 0.1s (y 20, spring 0.8s).
 */
import type { ReactNode } from "react";
import { Appear } from "./Appear";
import { Eyebrow } from "./Eyebrow";
import styles from "./SectionHeader.module.css";

type SectionHeaderProps = {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  /** Heading level and size. Defaults to h2. */
  level?: "h2" | "h3";
  align?: "center" | "left";
  className?: string;
};

export function SectionHeader({
  eyebrow,
  title,
  description,
  level = "h2",
  align = "center",
  className,
}: SectionHeaderProps) {
  const Heading = level;
  return (
    <header className={[styles.header, styles[align], className].filter(Boolean).join(" ")}>
      <div className={styles.top}>
        <Appear delay={0}>
          <Eyebrow>{eyebrow}</Eyebrow>
        </Appear>
        <Appear delay={0.1}>
          <Heading className={level === "h2" ? "t-h2" : "t-h3"}>{title}</Heading>
        </Appear>
      </div>
      {description ? (
        <Appear delay={0.1}>
          <p className={`t-body-18 ${styles.description}`}>{description}</p>
        </Appear>
      ) : null}
    </header>
  );
}
