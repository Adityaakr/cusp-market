"use client";

/**
 * Appear-in-view wrapper for the market sections. Unlike the shared <Appear>,
 * it takes the template's per-component trigger threshold (cards use 0.5).
 */
import { motion, type Transition } from "motion/react";
import type { ReactNode } from "react";

type InViewProps = {
  children: ReactNode;
  y?: number;
  delay?: number;
  transition: Transition;
  amount?: number;
  className?: string;
  as?: "div" | "li";
};

export function InView({ children, y = 50, delay = 0, transition, amount = 0.5, className, as = "div" }: InViewProps) {
  const Tag = motion[as];
  return (
    <Tag
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount }}
      transition={{ ...transition, delay }}
    >
      {children}
    </Tag>
  );
}
