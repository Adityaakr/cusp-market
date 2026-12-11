"use client";

/**
 * Appear-on-scroll wrapper matching the Framer template's appear effect:
 * start at opacity 0 and y offset, spring 0.8s / bounce 0.1, play once in view.
 */
import { motion, type Transition } from "motion/react";
import type { ReactNode } from "react";
import { springAppear } from "@/lib/tokens";

type AppearProps = {
  children: ReactNode;
  /** Start offset in px (template uses 50, 40 or 20). */
  y?: number;
  /** Start scale (the hero input card starts at 0.9). */
  scale?: number;
  delay?: number;
  transition?: Transition;
  className?: string;
  as?: "div" | "span" | "li" | "section" | "header";
  /** Play on mount instead of on scroll into view. */
  onMount?: boolean;
};

export function Appear({
  children,
  y = 20,
  scale,
  delay = 0,
  transition = springAppear,
  className,
  as = "div",
  onMount = false,
}: AppearProps) {
  const MotionTag = motion[as];
  const hidden = { opacity: 0, y, ...(scale !== undefined ? { scale } : {}) };
  const shown = { opacity: 1, y: 0, ...(scale !== undefined ? { scale: 1 } : {}) };
  const trigger = onMount
    ? { animate: shown }
    : { whileInView: shown, viewport: { once: true, amount: 0.2 } };

  return (
    <MotionTag className={className} initial={hidden} transition={{ ...transition, delay }} {...trigger}>
      {children}
    </MotionTag>
  );
}
