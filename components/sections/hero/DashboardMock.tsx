"use client";

/**
 * Coded stand-in for the template's dashboard screenshot, drawn as the CUSP app with an
 * agent at work: the task in the hero input (heroPrompt) discovers providers on chain, is
 * routed within budget, pays per request over a payment channel and checks every receipt.
 * Names follow the app's screens and docs/spec.md (receipt v1 fields, tiers). Values are
 * illustrative and the window chrome says "Devnet preview".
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

const nav = ["Models", "Agents", "Usage", "Providers", "Network"];

const runs = [
  { title: "Support triage agent", meta: "40 of 40 requests done", tone: styles.toneBlue, active: true },
  { title: "Invoice extractor", meta: "gpt-oss-20b · 2 min ago", tone: styles.toneGreen },
  { title: "Release notes writer", meta: "gemma-4-26b · 9 min ago", tone: styles.toneYellow },
];

const steps: { verb: string; text: ReactNode }[] = [
  { verb: "Discovered", text: <>6 providers for <b>qwen/qwen3-8b</b> on chain</> },
  { verb: "Routed", text: <>to the best score within budget, tier <b>audited</b></> },
  { verb: "Paid", text: <><b>0.0031 USDC</b> per request over a Solana payment channel</> },
  { verb: "Verified", text: <>every receipt at the <b>signed</b> tier: model, weights, provider key</> },
];

const receiptRows: [string, ReactNode][] = [
  ["Provider", "house-mac-01 · CUSP"],
  ["Model", "Qwen3 8B · Q4_K_M"],
  ["Latency", "2.4 s"],
  ["Tokens", "14,210 in · 1,184 out"],
  ["Cost", "0.0031 USDC"],
];

function Check() {
  return (
    <span className={styles.check} aria-hidden="true">
      <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
        <path d="M1.2 4.2 3.2 6 6.8 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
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
          <span className={styles.tabTitle}>CUSP · Agent runs</span>
        </span>
        <span className={styles.chromeLabel}>Devnet preview</span>
      </div>
      <div className={styles.app}>
        <div className={styles.appHeader}>
          <span className={styles.headLeft}>
            <LogoMark size={16} />
            <b className={styles.brand}>CUSP</b>
          </span>
          <span className={styles.headCenter}>
            {nav.map((item) => (
              <span key={item} className={[styles.navItem, item === "Agents" ? styles.navActive : ""].filter(Boolean).join(" ")}>
                {item}
              </span>
            ))}
          </span>
          <span className={styles.wallet}>
            <i />
            Agent wallet
          </span>
        </div>
        <div className={styles.body}>
          <aside className={styles.sidebar}>
            <div className={styles.sideTop}>
              <span className={styles.newRun}>+ New run</span>
              <span className={styles.sideCount}>3 agents</span>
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
              <span className={styles.who}>Support triage agent</span>
              <span className={styles.bubble}>{heroPrompt}</span>
            </div>
            <div className={styles.incoming}>
              <span className={styles.who}>CUSP</span>
              <ol className={styles.steps}>
                {steps.map((step) => (
                  <li key={step.verb}>
                    <Check />
                    <span className={styles.verb}>{step.verb}</span>
                    <span>{step.text}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className={styles.receipt}>
              <span className={styles.receiptHead}>
                <span className={styles.receiptTitle}>
                  Receipt <code className={styles.receiptId}>01JH4Q…7ZK</code>
                </span>
                <span className={styles.verified}>audited</span>
              </span>
              <dl className={styles.receiptGrid}>
                {receiptRows.map(([label, value]) => (
                  <div key={label} className={styles.receiptRow}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <span className={styles.explorer}>View anchor on Solana Explorer ↗</span>
            </div>
            <div className={styles.composer}>
              <span className={`${styles.composerCell} ${styles.composerNote}`}>Agent Kit · MCP</span>
              <span className={`${styles.composerCell} ${styles.composerMid}`}>
                <span className={styles.composerGroup}>
                  <span className={styles.squareLg}>+</span>
                  <span className={styles.composerHint}>Pay per request in USDC, no account or API key</span>
                </span>
                <span className={styles.composerGroup}>
                  <span className={`${styles.squareLg} ${styles.composerChip}`}>x402</span>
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
