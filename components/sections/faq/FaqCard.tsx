"use client";

/**
 * FAQ Card (Framer component hAOfR_mcZ), Closed and Open variants. Tapping the
 * card toggles it. Open: white surface with border and shadows, 24px padding,
 * answer revealed; closed: 12px 24px padding, transparent.
 */
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";
import { CornerBrackets } from "@/components/ui/Card";
import type { FaqItem } from "./data";
import { PlusMinus } from "./PlusMinus";
import styles from "./Faq.module.css";

const reveal = { type: "spring" as const, duration: 0.5, bounce: 0 };

export function FaqCard({ item }: { item: FaqItem }) {
  const [open, setOpen] = useState(Boolean(item.defaultOpen));
  const panelId = useId();
  return (
    <div className={styles.frame}>
      <CornerBrackets />
      <div className={[styles.surface, open ? styles.open : ""].filter(Boolean).join(" ")}>
        <h3 className={styles.questionHeading}>
          <button
            type="button"
            className={styles.question}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
          >
            <span className="t-title-20">{item.question}</span>
            <PlusMinus open={open} />
          </button>
        </h3>
        <AnimatePresence initial={false}>
          {open ? (
            <motion.div
              id={panelId}
              key="answer"
              className={styles.answerWrap}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={reveal}
            >
              <p className={`t-body-14 ${styles.answer}`}>{item.answer}</p>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
