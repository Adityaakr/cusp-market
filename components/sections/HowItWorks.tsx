"use client";

/**
 * How It Works (template section dv5Lyiz0v, component "How It Works Steps").
 * A tall section (330vh, min 2500px) whose step panel sticks 96px from the top.
 * Scrolling through the section moves the active step 1 -> 2 -> 3: the active card
 * lifts onto a white surface and the framed image swaps its mockup and caption.
 * The template's scroll-sequence clouds play behind it at 60% opacity.
 * On phones the panel is not sticky (as in the template): the cards are buttons
 * that switch the image above them.
 * Copy: the request path in docs/spec.md (sections 4, 5 and 7); mockup values are sample data.
 */
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion, useScroll } from "motion/react";
import { useRef, useState } from "react";
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { CloudSequence } from "./hero/CloudSequence";
import { FrameGrid } from "./product/FrameGrid";
import { PayMock, RouteMock, ServeMock, mockupSize } from "./product/mockups/Mockups";
import { ScaleToFit } from "./product/ScaleToFit";
import { SectionFrame } from "./product/SectionFrame";
import styles from "./product/HowItWorks.module.css";

const steps = [
  {
    badge: "STEPS 1–2",
    title: "Route the request",
    body: "Your OpenAI SDK calls /v1/chat/completions. The gateway assigns a seed, holds the worst-case cost and picks an endpoint by price, score and your routing rules.",
    caption: "Routed by price and score, with fallbacks",
    mock: <RouteMock />,
    size: mockupSize.route,
  },
  {
    badge: "STEPS 3–4",
    title: "Serve and sign",
    body: "A provider’s node streams the answer from its own engine and signs a receipt. The gateway checks the signature, the signer and the hashes, then countersigns.",
    caption: "Receipt signed, checked and countersigned",
    mock: <ServeMock />,
    size: mockupSize.serve,
  },
  {
    badge: "STEPS 5–6",
    title: "Pay and score",
    body: "Your credits or channel pay the actual cost. The provider gets a voucher for its share, 1% goes to the model’s developers, and audits feed the daily score.",
    caption: "Paid per checked response",
    mock: <PayMock />,
    size: mockupSize.pay,
  },
];

/** The template's variant transition: spring 0.4s, bounce 0.2. */
const variantSpring = { type: "spring", duration: 0.4, bounce: 0.2 } as const;

export function HowItWorks() {
  const sectionRef = useRef<HTMLDivElement>(null);
  const markerRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [active, setActive] = useState(0);
  const reduce = useReducedMotion();

  // The template's scroll-variant effect: three 50vh marker frames sit below the sticky panel,
  // and step n becomes active once marker n's top passes the middle of the viewport
  // (threshold 0.5, replayed in both directions). Step 1 is the default.
  const { scrollY } = useScroll();
  useMotionValueEvent(scrollY, "change", () => {
    if (window.matchMedia("(max-width: 809.98px)").matches) return;
    const line = window.innerHeight * 0.5;
    let next = 0;
    markerRefs.current.forEach((marker, i) => {
      if (marker && marker.getBoundingClientRect().top <= line) next = i;
    });
    setActive((prev) => (prev === next ? prev : next));
  });

  const select = (index: number) => {
    setActive(index);
    // On tablet and desktop, scroll so that step's marker sits a quarter of the way down the viewport.
    if (window.matchMedia("(max-width: 809.98px)").matches) return;
    const marker = markerRefs.current[index];
    if (!marker) return;
    const top = window.scrollY + marker.getBoundingClientRect().top - window.innerHeight * 0.25;
    window.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
  };

  const step = steps[active];

  return (
    <Section
      id={sectionIds.howItWorks}
      label="How It Works"
      lines="bottom"
      className={styles.section}
      innerClassName={styles.inner}
    >
      <div ref={sectionRef} className={styles.scrollArea} aria-hidden="true">
        <CloudSequence target={sectionRef} className={styles.clouds} />
        <div className={styles.surface} />
      </div>
      <SectionFrame />

      <div className={styles.content}>
        <SectionHeader
          eyebrow="how it works"
          title={
            <>
              From request to receipt <br className={styles.br} />
              to payout
            </>
          }
          description="Every request takes the same path: route, serve, sign, check, pay. No person approves a provider or a payout."
        />

        <div className={styles.sticky}>
          <div className={styles.steps}>
            <ol className={styles.cards}>
              {steps.map((s, i) => {
                const on = i === active;
                return (
                  <li key={s.badge} className={styles.cardCell}>
                    <CornerBrackets />
                    <button
                      type="button"
                      className={`${styles.card} ${on ? styles.cardOn : ""}`}
                      aria-current={on ? "step" : undefined}
                      onClick={() => select(i)}
                    >
                      <span className={`${styles.badge} ${on ? styles.badgeOn : ""}`}>{s.badge}</span>
                      <span className={styles.cardText}>
                        <span className={`t-title-24 ${styles.cardTitle}`}>{s.title}</span>
                        <span className={`t-body-15 ${styles.cardBody}`}>{s.body}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>

            <div className={styles.image}>
              <FrameGrid
                layout="steps"
                caption={
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span
                      key={step.caption}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={variantSpring}
                      style={{ display: "inline-block" }}
                    >
                      {step.caption}
                    </motion.span>
                  </AnimatePresence>
                }
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={active}
                    className={styles.mock}
                    initial={reduce ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, y: -16, scale: 0.98 }}
                    transition={variantSpring}
                    role="img"
                    aria-label={`${step.title}: ${step.caption}`}
                  >
                    <ScaleToFit width={step.size.width} height={step.size.height} max={1.2}>
                      {step.mock}
                    </ScaleToFit>
                  </motion.div>
                </AnimatePresence>
              </FrameGrid>
            </div>
          </div>
        </div>

        {steps.map((s, i) => (
          <div
            key={s.badge}
            ref={(el) => {
              markerRefs.current[i] = el;
            }}
            className={styles.marker}
            aria-hidden="true"
          />
        ))}
      </div>
    </Section>
  );
}
