/**
 * Motion presets read from the CUSP Framer project (read-only) for the market
 * sections. Kept in a plain module so server components can pass them to <InView>.
 */
import type { Transition } from "motion/react";

/** Testimonial and price card appear: spring stiffness 150, damping 30, mass 1. */
export const springCard: Transition = { type: "spring", stiffness: 150, damping: 30, mass: 1 };

/** FAQ card appear: spring 0.7s, bounce 0.1. */
export const springFaq: Transition = { type: "spring", duration: 0.7, bounce: 0.1 };

/** Pricing toggle appear: spring 0.6s, bounce 0.1. */
export const springToggle: Transition = { type: "spring", duration: 0.6, bounce: 0.1 };

/** Pricing toggle pill slide: tween, ease [0.44, 0, 0.56, 1], 0.2s. */
export const tweenToggle: Transition = { type: "tween", ease: [0.44, 0, 0.56, 1], duration: 0.2 };

/** Plus/minus button morph: tween, ease [0.66, 0, 0.43, 0.97], 0.5s. */
export const tweenPlusMinus: Transition = { type: "tween", ease: [0.66, 0, 0.43, 0.97], duration: 0.5 };

/** Final CTA star grid fade: 2s ease-out-expo after 0.6s. */
export const tweenStars: Transition = { type: "tween", ease: [0.16, 1, 0.3, 1], duration: 2, delay: 0.6 };
