/**
 * JS-side design tokens: breakpoints and motion presets.
 * Colours, type and spacing live as CSS variables in app/tokens.css.
 * Values come from the Verseo Framer template (read-only extraction).
 */
import type { Transition } from "motion/react";

/** Framer breakpoints. Desktop >= 1200, Tablet 810-1199.98, Phone <= 809.98. */
export const breakpoints = {
  tablet: 810,
  desktop: 1200,
} as const;

export const media = {
  phone: "(max-width: 809.98px)",
  tablet: "(min-width: 810px) and (max-width: 1199.98px)",
  belowDesktop: "(max-width: 1199.98px)",
  desktop: "(min-width: 1200px)",
} as const;

/** The template's default appear spring: 0.8s, bounce 0.1. */
export const springAppear: Transition = {
  type: "spring",
  duration: 0.8,
  bounce: 0.1,
};

/** Hero buttons use a slightly bouncier spring (bounce 0.2). */
export const springAppearBouncy: Transition = {
  type: "spring",
  duration: 0.8,
  bounce: 0.2,
};

/** Mobile drawer open/close: spring 0.4s, no bounce. */
export const springDrawer: Transition = {
  type: "spring",
  duration: 0.4,
  bounce: 0,
};

/** Drawer link reveal: tween ease-out-quart 0.5s. */
export const tweenLinkReveal: Transition = {
  type: "tween",
  ease: [0.25, 1, 0.5, 1],
  duration: 0.5,
};

/** Hero dashboard scroll-in transform spring (stiffness 400, damping 100). */
export const springScrollTransform = {
  stiffness: 400,
  damping: 100,
  mass: 1,
} as const;

/** Stagger delays the template uses for stacked appear effects. */
export const appearDelays = [0, 0.1, 0.2] as const;
