/**
 * Card surfaces from the template.
 * - "panel": white surface, 1px border, 12px radius (inner cards).
 * - "glass": translucent grey shell, 16px radius, 8px padding, layered shadow
 *   (the hero input card shell).
 * - "framed": transparent cell with a light border and 6px radius
 *   (footer panels; add <CornerBrackets/> for the bracket detail).
 * - "outline": full-bleed bordered frame with a translucent fill
 *   (the hero illustration frame).
 */
import type { HTMLAttributes, ReactNode } from "react";
import { CornerBracketIcon } from "./Icons";
import styles from "./Card.module.css";

type CardProps = HTMLAttributes<HTMLElement> & {
  variant?: "panel" | "glass" | "framed" | "outline";
  as?: "div" | "article" | "section";
  children?: ReactNode;
};

export function Card({ variant = "panel", as = "div", className, children, ...rest }: CardProps) {
  const Tag = as;
  return (
    <Tag className={[styles.card, styles[variant], className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </Tag>
  );
}

/** Four small rounded brackets pinned inside a framed card's corners. */
export function CornerBrackets() {
  return (
    <span className={styles.brackets} aria-hidden="true">
      <CornerBracketIcon className={`${styles.bracket} ${styles.bl}`} />
      <CornerBracketIcon className={`${styles.bracket} ${styles.br}`} />
      <CornerBracketIcon className={`${styles.bracket} ${styles.tl}`} />
      <CornerBracketIcon className={`${styles.bracket} ${styles.tr}`} />
    </span>
  );
}
