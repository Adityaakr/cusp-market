/**
 * Value Card (template component P65mVVEBn).
 * - "surface": the "With Icon" variant: a white raised card inside a quiet grey cell.
 * - "plain": the "Default" variant: content sits straight in the bordered cell, used for
 *   add-ons that are not live so they read as a step back from the core mechanism.
 * Both carry the template's corner brackets.
 */
import { CornerBrackets } from "@/components/ui/Card";
import type { ValueCardCopy } from "./content";
import { PixelIcon, StatusTag } from "./parts";
import styles from "./Features.module.css";

export function ValueCard({ card, variant = "surface" }: { card: ValueCardCopy; variant?: "surface" | "plain" }) {
  const inner = (
    <>
      <div className={styles.cardTop}>
        <PixelIcon name={card.icon} accent={card.accent} size={32} />
        {card.status ? <StatusTag status={card.status} /> : null}
      </div>
      <div className={styles.cardText}>
        <div className={styles.cardMain}>
          <h3 className={`t-title-24 ${styles.cardTitle}`}>{card.title}</h3>
          <p className={`t-body-15 ${styles.cardBody}`}>{card.text}</p>
        </div>
        <p className="t-body-12">{card.note}</p>
      </div>
    </>
  );

  return (
    <article className={`${styles.card} ${variant === "surface" ? styles.cardWithSurface : styles.cardPlain}`}>
      <CornerBrackets />
      {variant === "surface" ? <div className={styles.cardSurface}>{inner}</div> : inner}
    </article>
  );
}
