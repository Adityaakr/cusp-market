/**
 * Tier card, drawn in the template's Testimonial Card (Framer component GnazsDOn2): outer 1.5px frame with
 * corner brackets and 10px padding, inner 24px surface, the raised variant white with shadows.
 * Top: the tier label in the date slot and what it applies to. Body: what it proves.
 * Footer: what it does not prove, in the author slot.
 */
import { CornerBrackets } from "@/components/ui/Card";
import { PixelIcon } from "../product/PixelIcon";
import type { Tier } from "./data";
import styles from "./Testimonials.module.css";

export function TierCard({ tier }: { tier: Tier }) {
  return (
    <figure className={styles.frame}>
      <CornerBrackets />
      <div className={[styles.surface, tier.raised ? styles.raised : ""].filter(Boolean).join(" ")}>
        <div className={styles.top}>
          <div className={styles.meta}>
            <span className={styles.date}>{tier.tier}</span>
            <span className={styles.dateRow}>
              <span className={styles.date}>{tier.appliesTo}</span>
            </span>
          </div>
          <blockquote className={`t-body-15 ${styles.text}`}>
            <span className="sr-only">Proves: </span>
            {tier.tabletProves ? (
              <>
                <span className={styles.fullText}>{tier.proves}</span>
                <span className={styles.tabletText}>{tier.tabletProves}</span>
              </>
            ) : (
              tier.proves
            )}
          </blockquote>
        </div>
        <figcaption className={styles.author}>
          <span className={styles.avatar} aria-hidden="true">
            <PixelIcon name={tier.icon} size={20} color={tier.color} />
          </span>
          <span className={styles.who}>
            <span className="t-body-14">Does not prove</span>
            <span className="t-body-12">{tier.doesNotProve}</span>
          </span>
        </figcaption>
      </div>
    </figure>
  );
}
