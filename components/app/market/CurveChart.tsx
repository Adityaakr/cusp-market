"use client";

/**
 * The CUSP Curve: clearing and resale prices by model and delivery month, with
 * the providers' spot price for reference. Lines draw in on first view; hover
 * or tap a month for the values.
 */
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CurvePoint } from "@/lib/cusp";
import { monthShort, pct, price } from "@/lib/cusp/format";
import { MODELS, modelInfo } from "@/lib/cusp/models";
import { cx } from "../ui";
import styles from "./CurveChart.module.css";

const PAD = { top: 20, right: 20, bottom: 34, left: 52 };

function linePath(points: ({ x: number; y: number } | null)[]): string {
  let d = "";
  let pen = false;
  for (const p of points) {
    if (!p) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    pen = true;
  }
  return d;
}

export function CurveChart({ points, currentMonth, height = 320 }: { points: CurvePoint[]; currentMonth: string; height?: number }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [showSpot, setShowSpot] = useState(true);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const models = useMemo(() => {
    const present = new Set(points.map((p) => p.model));
    const catalog = MODELS.map((m) => m.name).filter((m) => present.has(m));
    return [...catalog, ...[...present].filter((m) => !catalog.includes(m)).sort()];
  }, [points]);
  const months = useMemo(() => [...new Set(points.map((p) => p.deliveryMonth))].sort(), [points]);
  const visible = models.filter((m) => !hidden.has(m));

  const values = points
    .filter((p) => !hidden.has(p.model))
    .flatMap((p) => [p.clearing, p.resale, showSpot ? p.spot : null])
    .filter((v): v is number => v != null);
  const lo = values.length ? Math.min(...values) : 0;
  const hi = values.length ? Math.max(...values) : 1;
  const span = hi - lo || 0.1;
  const yMin = Math.max(0, lo - span * 0.12);
  const yMax = hi + span * 0.12;

  const innerW = width - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (months.length <= 1 ? innerW / 2 : (i / (months.length - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - ((v - yMin) / (yMax - yMin)) * innerH;
  const ticks = Array.from({ length: 5 }, (_, i) => yMin + ((yMax - yMin) * i) / 4);
  const nowIndex = months.indexOf(currentMonth);

  const byModel = (model: string) => months.map((m) => points.find((p) => p.model === model && p.deliveryMonth === m) ?? null);

  const onMove = (clientX: number) => {
    const el = boxRef.current;
    if (!el || months.length === 0) return;
    const rect = el.getBoundingClientRect();
    const rel = clientX - rect.left - PAD.left;
    const i = Math.round((rel / innerW) * (months.length - 1));
    setHover(Math.max(0, Math.min(months.length - 1, i)));
  };

  const toggle = (m: string) =>
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(m)) next.delete(m);
      else if (visible.length > 1) next.add(m);
      return next;
    });

  return (
    <div className={styles.wrap}>
      <div className={styles.legend}>
        {models.map((m) => (
          <button
            key={m}
            type="button"
            className={cx(styles.chip, hidden.has(m) && styles.chipOff)}
            onClick={() => toggle(m)}
            aria-pressed={!hidden.has(m)}
          >
            <span className={styles.swatch} style={{ background: modelInfo(m).color }} />
            {m}
          </button>
        ))}
        {points.some((p) => p.spot != null) ? (
          <button type="button" className={cx(styles.chip, styles.chipKey, !showSpot && styles.chipOff)} onClick={() => setShowSpot((v) => !v)} aria-pressed={showSpot}>
            <span className={styles.dash} /> spot reference
          </button>
        ) : null}
        <span className={cx(styles.chip, styles.chipKey, styles.static)}>
          <span className={styles.ring} /> last resale
        </span>
      </div>

      <div
        ref={boxRef}
        className={styles.chart}
        style={{ height }}
        onMouseMove={(e) => onMove(e.clientX)}
        onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => onMove(e.touches[0].clientX)}
        onTouchMove={(e) => onMove(e.touches[0].clientX)}
      >
        <svg width={width} height={height} role="img" aria-label="CUSP Curve: clearing price by model and delivery month">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={styles.grid} />
              <text x={PAD.left - 10} y={y(t)} className={styles.axis} textAnchor="end" dominantBaseline="middle">
                ${t.toFixed(2)}
              </text>
            </g>
          ))}
          {months.map((m, i) => (
            <text key={m} x={x(i)} y={height - 10} className={cx(styles.axis, i === nowIndex && styles.axisNow)} textAnchor="middle">
              {monthShort(m)}
            </text>
          ))}
          {nowIndex >= 0 ? (
            <g>
              <rect x={x(nowIndex) - 1} y={PAD.top} width={2} height={innerH} className={styles.nowBar} />
              <text x={x(nowIndex) + 6} y={PAD.top + 10} className={styles.nowLabel}>
                delivering now
              </text>
            </g>
          ) : null}

          {showSpot
            ? visible.map((model) => {
                const series = byModel(model);
                return (
                  <motion.path
                    key={`spot-${model}`}
                    d={linePath(series.map((p, i) => (p?.spot != null ? { x: x(i), y: y(p.spot) } : null)))}
                    className={styles.spot}
                    style={{ stroke: modelInfo(model).color }}
                    initial={{ pathLength: 0, opacity: 0 }}
                    animate={{ pathLength: 1, opacity: 0.45 }}
                    transition={{ duration: 1.1, ease: [0.25, 1, 0.5, 1] }}
                  />
                );
              })
            : null}

          {visible.map((model, mi) => {
            const series = byModel(model);
            const color = modelInfo(model).color;
            return (
              <g key={model}>
                <motion.path
                  d={linePath(series.map((p, i) => (p?.clearing != null ? { x: x(i), y: y(p.clearing) } : null)))}
                  className={styles.line}
                  style={{ stroke: color }}
                  initial={{ pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 1.2, ease: [0.25, 1, 0.5, 1], delay: 0.1 + mi * 0.08 }}
                />
                {series.map((p, i) =>
                  p?.clearing != null ? (
                    <motion.circle
                      key={`c-${i}`}
                      cx={x(i)}
                      cy={y(p.clearing)}
                      r={hover === i ? 5 : 3.5}
                      fill={color}
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={{ type: "spring", duration: 0.6, bounce: 0.3, delay: 0.4 + i * 0.05 }}
                    />
                  ) : null,
                )}
                {series.map((p, i) =>
                  p?.resale != null ? <circle key={`r-${i}`} cx={x(i)} cy={y(p.resale)} r={4.5} className={styles.resale} style={{ stroke: color }} /> : null,
                )}
              </g>
            );
          })}

          {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + innerH} className={styles.cross} /> : null}
        </svg>

        <AnimatePresence>
          {hover !== null ? (
            <motion.div
              key="tip"
              className={styles.tip}
              style={{ left: Math.min(Math.max(x(hover) + 14, 8), width - 250), top: PAD.top }}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
            >
              <p className={styles.tipHead}>Delivery {monthShort(months[hover])}</p>
              <table className={styles.tipTable}>
                <tbody>
                  {visible.map((model) => {
                    const p = points.find((q) => q.model === model && q.deliveryMonth === months[hover]);
                    return (
                      <tr key={model}>
                        <td>
                          <span className={styles.swatch} style={{ background: modelInfo(model).color }} />
                          {model}
                        </td>
                        <td>{price(p?.clearing)}</td>
                        <td className={styles.tipMuted}>
                          {p?.clearing != null && p.spot ? `−${pct((p.spot - p.clearing) / p.spot, 0)}` : p?.spot ? "open" : ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
