"use client";

/**
 * Hero input card (template "Chat input"), relabelled for CUSP: the tabs are the four
 * things CUSP gives a developer (docs/spec.md section 1), and the prompt types out the
 * routing request that the dashboard below carries out. Illustrative, not interactive.
 * With reduced motion (or before hydration) the whole prompt shows at once.
 */
import { useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { DotGridIcon, SparkleIcon, WaveformIcon } from "@/components/ui/Icons";
import styles from "./Hero.module.css";

const tabs: { label: string; tone: BadgeTone }[] = [
  { label: "Choose", tone: "blue" },
  { label: "Check", tone: "green" },
  { label: "Pay", tone: "yellow" },
  { label: "Rank", tone: "violet" },
];

export const heroPrompt = "Summarise 40 tickets with the fastest audited Qwen under $0.20 per 1M";

const START_DELAY = 700; // ms, after the card has appeared
const PER_CHAR = 38; // ms

function TypedPrompt() {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const [count, setCount] = useState(heroPrompt.length);

  useEffect(() => {
    if (reduce || !inView) return;
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      i += 1;
      setCount(i);
      if (i < heroPrompt.length) timer = setTimeout(tick, PER_CHAR);
    };
    setCount(0);
    timer = setTimeout(tick, START_DELAY);
    return () => clearTimeout(timer);
  }, [inView, reduce]);

  const typing = count < heroPrompt.length;
  return (
    <span ref={ref} className={`t-body-14 ${styles.chatPrompt}`}>
      {heroPrompt.slice(0, count)}
      <span className={[styles.caret, typing ? styles.caretTyping : ""].filter(Boolean).join(" ")} />
      {/* The untyped rest keeps its space, so the card never changes size. */}
      <span className={styles.chatRest}>{heroPrompt.slice(count)}</span>
    </span>
  );
}

export function ChatCard() {
  return (
    <div className={styles.chat} aria-hidden="true">
      <div className={styles.chatTop}>
        <SparkleIcon className={styles.chatSparkle} />
        <TypedPrompt />
      </div>
      <div className={styles.chatBottom}>
        <div className={styles.tabs}>
          {tabs.map((tab, i) => (
            <Badge key={tab.label} variant="tab" tone={tab.tone} active={i === 0} icon={<DotGridIcon />}>
              <span className={i === 0 ? undefined : styles.tabLabel}>{tab.label}</span>
            </Badge>
          ))}
        </div>
        <span className={styles.voice}>
          <WaveformIcon />
        </span>
      </div>
    </div>
  );
}
