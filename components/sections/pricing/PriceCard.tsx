"use client";

/**
 * Price Card (Framer component ZcSBnajNg). The featured card has a white raised
 * surface, the "Core fee" badge and a primary button; side cards are flat with
 * a secondary button. Switching views cross-fades the changing text.
 */
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/Button";
import { CornerBrackets } from "@/components/ui/Card";
import { FeeIcon } from "./FeeIcon";
import { pricingCopy, type FeeCard, type FeeView } from "./data";
import { Fit } from "./Fit";
import styles from "./Pricing.module.css";

function MinusIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" className={styles.minus}>
      <rect x="3" y="8.5" width="12" height="1.2" rx="0.6" fill="currentColor" />
    </svg>
  );
}

const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { type: "tween" as const, ease: [0.44, 0, 0.56, 1] as const, duration: 0.2 },
};

export function PriceCard({ card, view }: { card: FeeCard; view: FeeView }) {
  const content = card.views[view];
  return (
    <article className={[styles.card, card.featured ? styles.featured : ""].filter(Boolean).join(" ")}>
      <CornerBrackets />
      <div className={styles.surface}>
        <div className={styles.cardTop}>
          <FeeIcon tone={card.tone} />
          <span className={styles.badge} aria-hidden={!card.featured}>
            {pricingCopy.badge}
            <CornerBrackets />
          </span>
        </div>
        <div className={styles.block}>
          <div className={styles.heading}>
            <h3 className="t-title-28">{card.title}</h3>
            <AnimatePresence mode="wait" initial={false}>
              <motion.p key={`${view}-sub`} className="t-body-12" {...fade}>
                <Fit text={content.subtitle} />
              </motion.p>
            </AnimatePresence>
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.p key={`${view}-price`} className={styles.price} {...fade}>
              {content.price}
            </motion.p>
          </AnimatePresence>
          <Button
            href={pricingCopy.cta.href}
            variant={card.featured ? "primary" : "secondary"}
            width="full"
            className={styles.cardButton}
          >
            {pricingCopy.cta.label}
          </Button>
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.ul key={`${view}-list`} className={styles.bullets} {...fade}>
            {content.bullets.map((bullet) => (
              <li key={bullet.full} className={`t-body-15 ${styles.bullet}`}>
                <MinusIcon />
                <span>
                  <Fit text={bullet} />
                </span>
              </li>
            ))}
          </motion.ul>
        </AnimatePresence>
      </div>
    </article>
  );
}
