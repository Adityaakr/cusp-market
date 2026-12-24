"use client";

/**
 * Hero (template section YXKnmrrTt), rebuilt for CUSP.
 * Copy follows docs/spec.md section 1 (choose, check, pay, rank); nothing here adds
 * claims, customers or metrics, and the devnet status is stated in the navigation bar.
 *
 * Layers, bottom to top:
 *  1. scroll area: cloud image sequence + surface gradient (opacity 0.6, extends
 *     3466px down the page, fades in over a 1.2s spring)
 *  2. grid: edge lines, line grid with stars, pixel clusters
 *  3. text block: eyebrow, H1, description, buttons (appear 0 / 0.1 / 0.2s)
 *  4. illustration: input card over the dashboard mock
 */
import { motion } from "motion/react";
import { useRef } from "react";
import { Appear } from "@/components/ui/Appear";
import { Button } from "@/components/ui/Button";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { CircleStarIcon } from "@/components/ui/Icons";
import { EdgeLines } from "@/components/layout/EdgeLines";
import { sectionIds } from "@/lib/site";
import { springAppearBouncy } from "@/lib/tokens";
import { ChatCard } from "./hero/ChatCard";
import { CloudSequence } from "./hero/CloudSequence";
import { DashboardMock } from "./hero/DashboardMock";
import { HeroGrid } from "./hero/HeroGrid";
import styles from "./hero/Hero.module.css";

export const heroCopy = {
  eyebrow: "open inference marketplace",
  /** Line two ends with the official Solana logomark set inline before the word "Solana". */
  titleLines: ["The open market", "for AI inference on", "Solana"],
  description:
    "One OpenAI-compatible API for every open model. Route each request by price, latency or reputation across an open network of providers. Every response returns a signed receipt naming the exact model, and usage settles per token in USDC on Solana.",
  primary: { label: "Start building", href: "/docs/quickstart" },
  secondary: { label: "Run a node", href: "/docs/run-a-node" },
} as const;

export function Hero() {
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  return (
    <section id={sectionIds.hero} aria-labelledby="hero-title" className={styles.hero}>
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
          <Appear y={50} delay={0} className={styles.titleGroup}>
            <Eyebrow>{heroCopy.eyebrow}</Eyebrow>
            <h1 id="hero-title" className={`t-h1 ${styles.title}`}>
              <span className={styles.titleLine}>{heroCopy.titleLines[0]} </span>
              <span className={styles.titleLine}>
                {heroCopy.titleLines[1]}{" "}
                <span className={styles.solana}>
                  {/* Official Solana logomark (solana.com/branding, solanaLogoMark.svg), unmodified. */}
                  <img src="/logos/solana-logomark.svg" alt="" width={101} height={88} className={styles.solanaMark} draggable={false} />
                  {heroCopy.titleLines[2]}
                </span>
              </span>
            </h1>
          </Appear>
          <Appear y={40} delay={0.1}>
            <p className={`t-body-18 ${styles.description}`}>{heroCopy.description}</p>
          </Appear>
          <Appear y={40} delay={0.2} transition={springAppearBouncy} className={styles.buttons}>
            <Button href={heroCopy.primary.href} width={142} className={styles.heroButton}>
              {heroCopy.primary.label}
            </Button>
            <Button href={heroCopy.secondary.href} variant="secondary" width={142} className={styles.heroButton}>
              {heroCopy.secondary.label}
            </Button>
          </Appear>
        </div>
      </div>

      <div className={styles.illustration}>
        <Appear y={0} scale={0.9} delay={0.2} className={styles.chatWrap}>
          <ChatCard />
        </Appear>
        <div className={styles.frame}>
          <DashboardMock scale={1} className={styles.dashDesktop} />
          <DashboardMock scale="fit" className={styles.dashTablet} />
          <DashboardMock scale={1.149} className={styles.dashPhone} />
        </div>
      </div>
    </section>
  );
}
