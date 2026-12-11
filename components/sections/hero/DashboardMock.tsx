"use client";

/**
 * Coded stand-in for the template's dashboard screenshot. The template image is
 * Verseo-specific, so this mirrors its layout as skeleton UI with CUSP labels taken
 * from the CUSP Framer project (claim example marked illustrative).
 *
 * Drawn at the template's 956x320 size and scaled:
 * - "fit": scale to the container width (tablet)
 * - number: fixed scale (desktop 1, phone 1.149 bleeding off the right edge)
 *
 * Transform effect (template styleTransformEffect): starts at rotateX 40deg, scale 0.8,
 * y -80 and springs flat (stiffness 400, damping 100) when it comes into view.
 */
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { springScrollTransform } from "@/lib/tokens";
import styles from "./DashboardMock.module.css";

const W = 956;
const H = 320;

function Skeleton({ w, h = 8, className }: { w: number | string; h?: number; className?: string }) {
  return <span className={[styles.sk, className].filter(Boolean).join(" ")} style={{ width: w, height: h }} />;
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
          <span className={styles.tabIcon} />
          <Skeleton w={84} h={10} className={styles.urlPill} />
        </span>
      </div>
      <div className={styles.app}>
        <div className={styles.appHeader}>
          <span className={styles.headLeft}>
            <span className={styles.square} />
            <Skeleton w={52} />
          </span>
          <span className={styles.headCenter}>
            <Skeleton w={52} h={14} />
            <Skeleton w={52} h={14} />
            <Skeleton w={52} h={14} />
            <Skeleton w={52} h={14} />
          </span>
          <Skeleton w={60} h={18} className={styles.headRight} />
        </div>
        <div className={styles.body}>
          <aside className={styles.sidebar}>
            <div className={styles.sideTop}>
              <span className={`${styles.tag} ${styles.tagLg}`}>New block</span>
            </div>
            {[0, 1, 2].map((i) => (
              <div key={i} className={styles.row}>
                <span className={styles.rowIcon} />
                <span className={styles.rowLines}>
                  <Skeleton w={108} />
                  <Skeleton w={46} />
                </span>
              </div>
            ))}
          </aside>
          <div className={styles.main}>
            <div className={styles.outgoing}>
              <span className={styles.tag}>claim</span>
              <span className={styles.bubble}>
                1,000M tokens of one open-weight model,
                <br />
                one delivery month (illustrative)
              </span>
              <Skeleton w={188} />
              <Skeleton w={46} />
            </div>
            <div className={styles.incoming}>
              <Skeleton w={170} />
              <Skeleton w={188} />
              <span className={styles.lineRow}>
                <Skeleton w={46} />
                <Skeleton w={68} />
              </span>
              <span className={`${styles.tag} ${styles.status}`}>
                <span className={styles.statusIcon}>
                  <i />
                  <i />
                  <i />
                </span>
                redeeming
              </span>
            </div>
            <div className={styles.composer}>
              <span className={styles.composerCell} />
              <span className={`${styles.composerCell} ${styles.composerMid}`}>
                <span className={styles.composerGroup}>
                  <span className={styles.squareLg} />
                  <Skeleton w={40} />
                </span>
                <span className={styles.composerGroup}>
                  <span className={styles.squareLg} />
                  <span className={styles.squareLg} />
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
