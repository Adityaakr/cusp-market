"use client";

/**
 * Inner-page hero (Framer "Hero inner pages", used by /contact-us,
 * /privacy-policy and /terms-of-service): the home hero's cloud scroll area,
 * edge lines and line grid behind a centred text block with circle-star
 * corners, then a framed card. Title 0s, description 0.1s, card 0.2s
 * (y 50, spring 0.8s / bounce 0.1, on mount).
 */
import { motion } from "motion/react";
import { useRef, type ReactNode } from "react";
import { Appear } from "@/components/ui/Appear";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { CircleStarIcon } from "@/components/ui/Icons";
import { EdgeLines } from "@/components/layout/EdgeLines";
import { CloudSequence } from "@/components/sections/hero/CloudSequence";
import { HeroGrid } from "@/components/sections/hero/HeroGrid";
import styles from "./InnerHero.module.css";

type InnerHeroProps = {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
  /** Space below the card: the contact page leaves room before the next section. */
  roomy?: boolean;
};

export function InnerHero({ eyebrow, title, description, children, roomy = false }: InnerHeroProps) {
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  return (
    <section aria-labelledby="page-title" className={[styles.hero, roomy ? styles.roomy : ""].filter(Boolean).join(" ")}>
      <motion.div
        ref={scrollAreaRef}
        className={styles.scrollArea}
        initial={{ opacity: 0 }}
        animate={{ opacity: 0.6 }}
        transition={{ type: "spring", duration: 1.2, bounce: 0 }}
        aria-hidden="true"
      >
        <CloudSequence target={scrollAreaRef} className={styles.clouds} />
        <div className={styles.surface} />
      </motion.div>

      <EdgeLines className={styles.edges} />
      <HeroGrid />

      <div className={styles.textBlock}>
        <CircleStarIcon className={`${styles.corner} ${styles.cornerLeft}`} />
        <CircleStarIcon className={`${styles.corner} ${styles.cornerRight}`} />
        <div className={styles.textInner}>
          <div className={styles.titleGroup}>
            <Appear y={50} delay={0} onMount>
              <Eyebrow>{eyebrow}</Eyebrow>
            </Appear>
            <Appear y={50} delay={0} onMount>
              <h1 id="page-title" className="t-h1">
                {title}
              </h1>
            </Appear>
          </div>
          <Appear y={50} delay={0.1} onMount>
            <p className={`t-body-18 ${styles.description}`}>{description}</p>
          </Appear>
        </div>
      </div>

      <Appear y={50} delay={0.2} onMount className={styles.card}>
        {children}
      </Appear>
    </section>
  );
}
