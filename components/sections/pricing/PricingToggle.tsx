"use client";

/**
 * Pricing Toggle (Framer component CsUvJqla8): 268px, 4px padding, 2px border,
 * two 130x42 options. The black pill slides between them (tween 0.2s,
 * ease [0.44, 0, 0.56, 1]) and lightens on hover.
 */
import { motion } from "motion/react";
import { tweenToggle } from "../market/motion";
import type { FeeView } from "./data";
import styles from "./Pricing.module.css";

type PricingToggleProps = {
  options: { id: FeeView; label: string }[];
  value: FeeView;
  onChange: (value: FeeView) => void;
};

export function PricingToggle({ options, value, onChange }: PricingToggleProps) {
  return (
    <div className={styles.toggle} role="group" aria-label="Show fee rates or a worked example">
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            className={[styles.option, active ? styles.optionActive : ""].filter(Boolean).join(" ")}
            aria-pressed={active}
            onClick={() => onChange(option.id)}
          >
            {active ? (
              <motion.span layoutId="pricing-toggle-pill" className={styles.pill} transition={tweenToggle} />
            ) : null}
            <span className={styles.optionLabel}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
