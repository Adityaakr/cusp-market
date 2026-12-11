"use client";

/**
 * PricingCard block (Framer component SzpxSmUkT): the Rates / Example toggle,
 * 60px above three price cards. Cards appear in view (y 96, spring 150/30,
 * delays 0 / 0.1 / 0.2s); the toggle appears with a 0.6s spring.
 */
import { useState } from "react";
import { InView } from "../market/InView";
import { springCard, springToggle } from "../market/motion";
import { feeCards, pricingCopy, type FeeView } from "./data";
import { PriceCard } from "./PriceCard";
import { PricingToggle } from "./PricingToggle";
import styles from "./Pricing.module.css";

export function PricingCards() {
  const [view, setView] = useState<FeeView>("rates");
  return (
    <div className={styles.block60}>
      <InView y={50} transition={springToggle} amount={0.5}>
        <PricingToggle options={pricingCopy.views} value={view} onChange={setView} />
      </InView>
      <div className={styles.cards}>
        {feeCards.map((card, i) => (
          <InView key={card.title} className={styles.cardCell} y={96} delay={i * 0.1} transition={springCard} amount={0.3}>
            <PriceCard card={card} view={view} />
          </InView>
        ))}
      </div>
    </div>
  );
}
