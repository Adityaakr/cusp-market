/**
 * Badge / tag in the template's Badge 12 style.
 * - "tab": the segmented tabs in the hero input card (active = white with border).
 * - "tag": a tinted pill (e.g. "claim", "redeeming" labels in the dashboard mock).
 * - "outline": neutral bordered pill for labels on white surfaces.
 */
import type { ReactNode } from "react";
import styles from "./Badge.module.css";

export type BadgeTone = "neutral" | "blue" | "green" | "yellow" | "violet" | "red";

type BadgeProps = {
  children: ReactNode;
  variant?: "tab" | "tag" | "outline";
  tone?: BadgeTone;
  active?: boolean;
  icon?: ReactNode;
  mono?: boolean;
  className?: string;
};

export function Badge({
  children,
  variant = "tag",
  tone = "neutral",
  active = false,
  icon,
  mono = false,
  className,
}: BadgeProps) {
  const classes = [
    styles.badge,
    styles[variant],
    styles[`tone-${tone}`],
    active ? styles.active : "",
    mono ? styles.mono : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={classes}>
      {icon ? <span className={styles.icon}>{icon}</span> : null}
      {children}
    </span>
  );
}
