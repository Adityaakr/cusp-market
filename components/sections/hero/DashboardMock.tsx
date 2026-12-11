"use client";

/**
 * Coded stand-in for the template's dashboard screenshot, drawn as the CUSP app with an
 * agent at work: the prompt in the hero input (heroPrompt) runs through a sealed
 * auction, mints the claim token, and redeems through the gateway with a provider-signed
 * receipt. Names and layout follow the app's screens (Models, Market, Portfolio, Gateway,
 * Providers; claim symbols like cDSF-JAN27-1). Prices follow the product doc's worked
 * example ($0.30 clearing); every figure is illustrative and the window says so. The
 * story is reserving and using capacity, never resale (consumption-only marketing).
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

const nav = ["Models", "Market", "Portfolio", "Gateway", "Providers"];

const runs = [
  { title: "Reserve DSF · Jan", meta: "cleared $0.30", tone: styles.toneBlue, active: true },
  { title: "Redeem via gateway", meta: "receipts signing", tone: styles.toneGreen },
  { title: "Settle window", meta: "on Jan 31", tone: styles.toneYellow },
];

type Step = { text: ReactNode; state: "done" | "live" };

const steps: Step[] = [
  {
    state: "done",
    text: (
      <>
        Sealed bid committed: <b>500M</b> tokens at up to <b>$0.32</b> / 1M
      </>
    ),
  },
  {
    state: "done",
    text: (
      <>
        Auction cleared at <b>$0.30</b> / 1M, one price for every winner
      </>
    ),
  },
  {
    state: "done",
    text: (
      <>
        Minted <b>500M cDSF-JAN27-1</b> to the agent’s account, $150 paid
      </>
    ),
  },
  {
    state: "live",
    text: (
      <>
        Redeeming through the gateway: <b>1,184</b> tokens, receipt signed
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
          <span className={styles.tabTitle}>CUSP · Gateway</span>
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
              <span key={item} className={[styles.navItem, item === "Gateway" ? styles.navActive : ""].filter(Boolean).join(" ")}>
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
              <span className={`${styles.tag} ${styles.tagLg}`}>New run</span>
              <span className={styles.sideCount}>illustrative</span>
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
              <span className={`${styles.tag} ${styles.tagAgent}`}>agent</span>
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
                <span>Receipt #0412</span>
                <span className={styles.verified}>provider signed</span>
              </span>
              <span className={styles.receiptRow}>
                <span>Model</span>
                <b>DeepSeek V4.1 Flash</b>
              </span>
              <span className={styles.receiptRow}>
                <span>Latency</span>
                <b>412 ms</b>
              </span>
              <span className={styles.receiptRow}>
                <span>CUSP Score</span>
                <b>96.4</b>
              </span>
              <span className={styles.scoreBar}>
                <i style={{ width: "96.4%" }} />
              </span>
            </div>
            <div className={styles.composer}>
              <span className={`${styles.composerCell} ${styles.composerNote}`}>agent · 3 runs</span>
              <span className={`${styles.composerCell} ${styles.composerMid}`}>
                <span className={styles.composerGroup}>
                  <span className={styles.squareLg}>+</span>
                  <span className={styles.composerHint}>Ask the agent to reserve, redeem or settle</span>
                </span>
                <span className={styles.composerGroup}>
                  <span className={`${styles.squareLg} ${styles.composerMono}`}>DSF</span>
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
