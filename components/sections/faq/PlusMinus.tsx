"use client";

/**
 * Plus Minus Button Small (Framer component niJR61fvd): a 40px square with
 * corner brackets. Closed shows a bordered plus; open drops the border and the
 * icon turns into a minus (tween 0.5s, ease [0.66, 0, 0.43, 0.97]).
 */
import { motion } from "motion/react";
import { CornerBrackets } from "@/components/ui/Card";
import { tweenPlusMinus } from "../market/motion";
import styles from "./Faq.module.css";

export function PlusMinus({ open }: { open: boolean }) {
  return (
    <span className={[styles.plusMinus, open ? styles.plusMinusOpen : ""].filter(Boolean).join(" ")} aria-hidden="true">
      <CornerBrackets />
      <motion.svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        initial={false}
        animate={{ rotate: open ? 180 : -180 }}
        transition={tweenPlusMinus}
      >
        <rect x="5" y="11.25" width="14" height="1.5" rx="0.75" fill="currentColor" />
        <motion.rect
          x="11.25"
          y="5"
          width="1.5"
          height="14"
          rx="0.75"
          fill="currentColor"
          initial={false}
          animate={{ scaleY: open ? 0 : 1 }}
          style={{ originX: "50%", originY: "50%" }}
          transition={tweenPlusMinus}
        />
      </motion.svg>
    </span>
  );
}
