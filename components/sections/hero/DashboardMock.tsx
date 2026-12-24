"use client";

/**
 * Coded stand-in for the template's dashboard screenshot, drawn as the CUSP app's
 * playground: the prompt in the hero input (heroPrompt) is routed to an endpoint, served
 * by a provider node, and checked against its signed receipt in the browser. Names follow
 * the app's screens and docs/spec.md (receipt v1 fields, tiers, score). Every figure is
 * sample data and the window says so.
 *
 * Drawn at the template's 956x320 size and scaled:
 * - "fit": scale to the container width (tablet)
 * - number: fixed scale (desktop 1, phone 1.149 bleeding off the right edge)
 *
 * Transform effect (template styleTransformEffect): starts at rotateX 40deg, scale 0.8,
 * y -80 and springs flat (stiffness 400, damping 100) when it comes into view.
 */
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { LogoMark } from "@/components/layout/Logo";
import { springScrollTransform } from "@/lib/tokens";
import { heroPrompt } from "./ChatCard";
import styles from "./DashboardMock.module.css";

const W = 956;
const H = 320;

const nav = ["Models", "Playground", "Usage", "Providers", "Network"];

const runs = [
  { title: "qwen/qwen3-8b · chat", meta: "routed by price × score", tone: styles.toneBlue, active: true },
  { title: "Receipt check", meta: "in the browser", tone: styles.toneGreen },
  { title: "Credits", meta: "1.9998 test USDC left", tone: styles.toneYellow },
];

type Step = { text: ReactNode; state: "done" | "live" };

const steps: Step[] = [
  {
    state: "done",
    text: (
      <>
        Routed to <b>1 of 3</b> endpoints at tier <b>audited</b>, fallbacks on
      </>
    ),
  },
  {
    state: "done",
    text: (
      <>
        Seed <b>41872</b> assigned, request hash pinned before serving
      </>
    ),
  },
  {
    state: "done",
    text: (
      <>
        Streamed <b>1,184</b> tokens from a llama.cpp node, receipt signed
      </>
    ),
  },
  {
    state: "live",
    text: (
      <>
        Checking the receipt: signature, signer, hashes and cost
      </>
    ),
  },
];

function Check({ live }: { live?: boolean }) {
  return (
    <span className={[styles.check, live ? styles.checkLive : ""].filter(Boolean).join(" ")} aria-hidden="true">
      {live ? (
        <>
          <i />
          <i />
          <i />
        </>
      ) : (
        <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
          <path d="M1.2 4.2 3.2 6 6.8 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

function Window() {
  return (
    <div className={styles.window}>
      <div className={styles.chrome}>
        <span className={styles.lights}>
          <i style={{ background: "rgb(236,107,94)" }} />
          <i style={{ background: "rgb(245,190,79)" }} />
          <i style={{ background: "rgb(98,197,84)" }} />
        </span>
        <span className={styles.tab}>
          <LogoMark size={12} className={styles.tabIcon} />
          <span className={styles.tabTitle}>CUSP · Playground</span>
        </span>
      </div>
      <div className={styles.app}>
        <div className={styles.appHeader}>
          <span className={styles.headLeft}>
            <LogoMark size={16} />
            <b className={styles.brand}>CUSP</b>
          </span>
          <span className={styles.headCenter}>
            {nav.map((item) => (
              <span key={item} className={[styles.navItem, item === "Playground" ? styles.navActive : ""].filter(Boolean).join(" ")}>
                {item}
              </span>
            ))}
          </span>
          <span className={styles.wallet}>
            <i />
            Devnet wallet
          </span>
        </div>
        <div className={styles.body}>
          <aside className={styles.sidebar}>
            <div className={styles.sideTop}>
              <span className={`${styles.tag} ${styles.tagLg}`}>New chat</span>
              <span className={styles.sideCount}>sample data</span>
            </div>
            {runs.map((run) => (
              <div key={run.title} className={[styles.row, run.active ? styles.rowActive : ""].filter(Boolean).join(" ")}>
                <span className={`${styles.rowIcon} ${run.tone}`} />
                <span className={styles.rowLines}>
                  <span className={styles.rowTitle}>{run.title}</span>
                  <span className={styles.rowMeta}>{run.meta}</span>
                </span>
              </div>
            ))}
          </aside>
          <div className={styles.main}>
            <div className={styles.outgoing}>
              <span className={styles.tag}>you</span>
              <span className={styles.bubble}>{heroPrompt}</span>
            </div>
            <div className={styles.incoming}>
              <span className={`${styles.tag} ${styles.tagAgent}`}>cusp</span>
              <ol className={styles.steps}>
                {steps.map((step, i) => (
                  <li key={i} className={step.state === "live" ? styles.stepLive : undefined}>
                    <Check live={step.state === "live"} />
                    <span>{step.text}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className={styles.receipt}>
              <span className={styles.receiptHead}>
                <span>Receipt 01JH4Q</span>
                <span className={styles.verified}>signed · audited</span>
              </span>
              <span className={styles.receiptRow}>
                <span>Model</span>
                <b>Qwen3 8B · Q4_K_M</b>
              </span>
              <span className={styles.receiptRow}>
                <span>Cost</span>
                <b>$0.00031</b>
              </span>
              <span className={styles.receiptRow}>
                <span>Score</span>
                <b>95.7</b>
              </span>
              <span className={styles.scoreBar}>
                <i style={{ width: "95.7%" }} />
              </span>
            </div>
            <div className={styles.composer}>
              <span className={`${styles.composerCell} ${styles.composerNote}`}>openai sdk · /v1</span>
              <span className={`${styles.composerCell} ${styles.composerMid}`}>
                <span className={styles.composerGroup}>
                  <span className={styles.squareLg}>+</span>
                  <span className={styles.composerHint}>Set a model, a price cap or a minimum tier</span>
                </span>
                <span className={styles.composerGroup}>
                  <span className={`${styles.squareLg} ${styles.composerMono}`}>8B</span>
                  <span className={`${styles.squareLg} ${styles.squareDark}`}>
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                      <path d="M5 8.5v-7M2 4l3-2.5L8 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                </span>
              </span>
              <span className={styles.composerCell} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type DashboardMockProps = {
  /** "fit" scales to the container width; a number is a fixed scale. */
  scale: number | "fit";
  className?: string;
};

export function DashboardMock({ scale, className }: DashboardMockProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [fitScale, setFitScale] = useState(1);
  const reduce = useReducedMotion();

  useEffect(() => {
    if (scale !== "fit" || !boxRef.current) return;
    const el = boxRef.current;
    const ro = new ResizeObserver(([entry]) => setFitScale(entry.contentRect.width / W));
    ro.observe(el);
    return () => ro.disconnect();
  }, [scale]);

  const s = scale === "fit" ? fitScale : scale;


  return (
    <div
      ref={boxRef}
      className={[styles.box, className].filter(Boolean).join(" ")}
      style={{ height: H * s, width: scale === "fit" ? "100%" : W * s }}
      aria-hidden="true"
    >
      <motion.div
        className={styles.perspective}
        style={{ transformPerspective: 1200 }}
        initial={reduce ? false : { rotateX: 40, scale: 0.8, y: -80 }}
        whileInView={{ rotateX: 0, scale: 1, y: 0 }}
        viewport={{ once: true, amount: 0.1 }}
        transition={{ type: "spring", ...springScrollTransform }}
      >
        <div className={styles.canvas} style={{ width: W, height: H, transform: `scale(${s})` }}>
          <Window />
        </div>
      </motion.div>
    </div>
  );
}
