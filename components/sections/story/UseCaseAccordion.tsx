"use client";

/**
 * Use Case accordion row (template component UHWRgunwm, with its "Animated Number Alternate"
 * tag dV9MCbPx1 and "Plus Minus Button Small" niJR61fvd).
 *
 * Closed: number tag, title, plus button, separated by a 2px rule.
 * Open: a window bar (traffic-light dots, label, pill) above a raised white card; the number
 * tag turns black and its line runs to a framed pixel icon, and the description shows.
 * Rows open independently; the first starts open, as in the template.
 * Variant changes use the template's spring (0.4s, no bounce); the tag line uses its
 * tween (0.6s, ease 0.66 0 0.43 0.97).
 */
import { AnimatePresence, motion, type Transition } from "motion/react";
import { useId, useState } from "react";
import { CornerBrackets } from "@/components/ui/Card";
import type { UseCaseCopy } from "./content";
import { MinusGlyph, PixelIcon, PlusGlyph, StatusTag } from "./parts";
import styles from "./UseCases.module.css";

const springVariant: Transition = { type: "spring", duration: 0.4, bounce: 0 };

export function UseCaseAccordion({ item, defaultOpen = false }: { item: UseCaseCopy; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const toggle = () => setOpen((value) => !value);

  const toggleButton = (placement: "end" | "inline") => (
    <button
      type="button"
      className={`${styles.toggle} ${placement === "end" ? styles.toggleEnd : styles.toggleInline}`}
      aria-expanded={open}
      aria-controls={bodyId}
      aria-label={`${open ? "Collapse" : "Expand"} ${item.title}`}
      data-open={open || undefined}
    >
      <CornerBrackets />
      {open ? <MinusGlyph size={20} /> : <PlusGlyph size={20} />}
    </button>
  );

  return (
    // The whole row toggles on click, as in the template; the buttons carry keyboard access.
    <div className={styles.item} data-open={open || undefined} onClick={toggle}>
      <CornerBrackets />

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="bar"
            className={styles.bar}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={springVariant}
            aria-hidden="true"
          >
            <div className={styles.barInner}>
              <span className={styles.dots}>
                <span className={styles.dotRed} />
                <span className={styles.dotYellow} />
                <span className={styles.dotGreen} />
              </span>
              <span className={styles.barDivider} />
              <span className={styles.barLabel}>{item.label}</span>
              <span className={styles.barPill} />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className={styles.group}>
        <div className={styles.left}>
          <NumberTag number={item.number} />
          <AnimatePresence initial={false}>
            {open ? (
              <motion.div
                key="panel"
                className={styles.panelWrap}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={springVariant}
              >
                <IconPanel item={item} />
              </motion.div>
            ) : null}
          </AnimatePresence>
          {toggleButton("inline")}
        </div>

        <div className={styles.textGroup}>
          <div className={styles.titleRow}>
            <h3 className={`t-title-28 ${styles.title}`}>{item.title}</h3>
            {item.status ? <StatusTag status={item.status} /> : null}
          </div>
          <AnimatePresence initial={false}>
            {open ? (
              <motion.div
                key="body"
                id={bodyId}
                className={styles.bodyWrap}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={springVariant}
              >
                <p className={`t-body-15 ${styles.body}`}>{item.text}</p>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>

        {toggleButton("end")}
      </div>
    </div>
  );
}

/** "001" tag: grey when closed; black when open, with its line running to the icon panel. */
function NumberTag({ number }: { number: string }) {
  return (
    <span className={styles.tag} aria-hidden="true">
      <span className={styles.tagBox}>{number}</span>
      <TagArrow className={styles.tagArrow} />
      <span className={styles.tagLine} />
      <TagArrowEnd className={styles.tagArrowEnd} />
    </span>
  );
}

/** Framed pixel icon: 8px outer frame, inner tile, corner dots and four connector notches. */
function IconPanel({ item }: { item: UseCaseCopy }) {
  return (
    <span className={styles.panel} aria-hidden="true">
      <span className={`${styles.panelDot} ${styles.panelDotTl}`} />
      <span className={`${styles.panelDot} ${styles.panelDotTr}`} />
      <span className={`${styles.panelDot} ${styles.panelDotBl}`} />
      <span className={`${styles.panelDot} ${styles.panelDotBr}`} />
      <Notch className={`${styles.notch} ${styles.notchLeft}`} />
      <Notch className={`${styles.notch} ${styles.notchRight}`} />
      <Notch className={`${styles.notch} ${styles.notchTop}`} />
      <Notch className={`${styles.notch} ${styles.notchBottom}`} />
      <span className={styles.panelTile}>
        <PixelIcon name={item.icon} accent={item.accent} size={32} />
      </span>
    </span>
  );
}

function TagArrow({ className }: { className?: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 17 17" fill="none" className={className}>
      <path d="M9 3C9 5.71122 10.7888 8 13.5 8H17V9H13.5C10.7888 9 9 11.2888 9 14V17H8V0H9V3Z" fill="currentColor" />
    </svg>
  );
}

function TagArrowEnd({ className }: { className?: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 17 17" fill="none" className={className}>
      <path d="M9 17H8V14C8 11.2888 6.21122 9 3.5 9H0V8H3C5.71122 8 8 6.21122 8 3.5V0H9V17Z" fill="currentColor" />
    </svg>
  );
}

function Notch({ className }: { className?: string }) {
  return (
    <svg width="49" height="17" viewBox="0 0 49 17" fill="none" className={className}>
      <path
        d="M 49 17 L 48 17 L 48 14 C 48 11.289 46.211 9 43.5 9 L 0 9 L 0 8 L 43 8 C 45.711 8 48 6.211 48 3.5 L 48 0 L 49 0 Z"
        fill="currentColor"
      />
    </svg>
  );
}
