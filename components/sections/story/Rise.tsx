"use client";

/**
 * Appear effect with an explicit in-view threshold, for template effects the shared
 * Appear primitive does not cover (it fixes the threshold at 0.2).
 * - Feature cards: y 96, spring stiffness 150 / damping 30, threshold 0.5, delays 0 to 0.3s.
 * - Use case rows: y 50, spring 0.7s / bounce 0.1, threshold 0.
 */
import { motion, type Transition } from "motion/react";
import type { ReactNode } from "react";

const springs: Record<"card" | "row", Transition> = {
  card: { type: "spring", stiffness: 150, damping: 30, mass: 1 },
  row: { type: "spring", duration: 0.7, bounce: 0.1 },
};

export function Rise({
  children,
  y,
  delay = 0,
  amount = 0.5,
  spring = "card",
  className,
  as = "div",
}: {
  children: ReactNode;
  y: number;
  delay?: number;
  amount?: number;
  /** Which template spring to use (a name, so server components can pass it). */
  spring?: "card" | "row";
  className?: string;
  as?: "div" | "li" | "article";
}) {
  const Tag = motion[as];
  return (
    <Tag
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount }}
      transition={{ ...springs[spring], delay }}
    >
      {children}
    </Tag>
  );
}
