"use client";

/**
 * The CUSP Curve: clearing and resale prices by model and delivery month, with
 * the providers' spot price for reference. "Index" rescales every model to its
 * own spot price (spot = 100), so a cheap model and an expensive one share one
 * axis. Lines draw in once; hover or tap a month for the values.
 */
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CurvePoint } from "@/lib/cusp";
import { monthShort, price } from "@/lib/cusp/format";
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
  // Start on the index when model prices differ by more than 5x: on a price axis the cheap lines sit flat on the floor.
  const [mode, setMode] = useState<"price" | "index">(() => {
    const cleared = points.map((p) => p.clearing).filter((v): v is number => v != null && v > 0);
    const hasSpot = points.some((p) => p.spot != null);
    return hasSpot && cleared.length > 1 && Math.max(...cleared) / Math.min(...cleared) > 5 ? "index" : "price";
  });
  const indexed = mode === "index";
  /** A point's value on the current axis: dollars per 1M, or relative to that point's spot (= 100). */
  const val = (p: CurvePoint | null | undefined, key: "clearing" | "resale" | "spot"): number | null => {
    const v = p?.[key];
    if (v == null) return null;
    if (!indexed) return v;
    return p?.spot ? (v / p.spot) * 100 : null;
  };
  const fmt = (v: number) => (indexed ? v.toFixed(0) : `$${v.toFixed(2)}`);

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
    .flatMap((p) => [val(p, "clearing"), val(p, "resale"), showSpot ? val(p, "spot") : null])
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

  const hasSpot = points.some((p) => p.spot != null);
  const last = (model: string) => [...points].filter((p) => p.model === model && p.clearing != null).sort((a, b) => b.deliveryMonth.localeCompare(a.deliveryMonth))[0]?.clearing;

  return (
    <div className={styles.wrap}>
      {hasSpot ? (
        <div className={styles.modes} role="group" aria-label="Axis">
          {(["price", "index"] as const).map((m) => (
            <button key={m} type="button" className={cx(styles.mode, mode === m && styles.modeOn)} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === "price" ? "Price per 1M" : "Index, spot = 100"}
            </button>
          ))}
        </div>
      ) : null}
      <div className={styles.legend}>
        {models.map((m) => (
          <button
            key={m}
            type="button"
            className={cx(styles.chip, hidden.has(m) && styles.chipOff)}
            onClick={() => toggle(m)}
            aria-pressed={!hidden.has(m)}
          >
            <span className={styles.chipName}>
              <span className={styles.swatch} style={{ background: modelInfo(m).color }} />
              {m}
            </span>
            <span className={styles.chipPrice}>{price(last(m))}</span>
          </button>
        ))}
        {hasSpot ? (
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
                {fmt(t)}
              </text>
            </g>
          ))}
          {months.map((m, i) => {
            // About 56px per label: on narrow charts keep every other month, always keeping "now".
            const step = innerW / Math.max(1, months.length - 1) < 56 ? 2 : 1;
            if (i % step !== 0 && i !== nowIndex) return null;
            if (step === 2 && i !== nowIndex && Math.abs(i - nowIndex) === 1) return null;
            return (
              <text key={m} x={x(i)} y={height - 10} className={cx(styles.axis, i === nowIndex && styles.axisNow)} textAnchor="middle">
                {monthShort(m)}
              </text>
            );
          })}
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
                    d={linePath(series.map((p, i) => { const v = val(p, "spot"); return v != null ? { x: x(i), y: y(v) } : null; }))}
                    className={styles.spot}
                    style={{ stroke: indexed ? "var(--ink-3)" : modelInfo(model).color }}
                    initial={{ pathLength: 0, opacity: 0 }}
                    animate={{ pathLength: 1, opacity: indexed ? 0.6 : 0.45 }}
                    transition={{ duration: 0.7, ease: [0.23, 1, 0.32, 1] }}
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
                  d={linePath(series.map((p, i) => { const v = val(p, "clearing"); return v != null ? { x: x(i), y: y(v) } : null; }))}
                  className={styles.line}
                  style={{ stroke: color }}
                  initial={{ pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.8, ease: [0.23, 1, 0.32, 1], delay: Math.min(mi, 5) * 0.04 }}
                />
                {series.map((p, i) => {
                  const v = val(p, "clearing");
                  return v != null ? (
                    <motion.circle
                      key={`c-${i}`}
                      cx={x(i)}
                      cy={y(v)}
                      r={hover === i ? 5 : 3.5}
                      fill={color}
                      stroke="var(--surface)"
                      strokeWidth={1.5}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.3, delay: 0.35 }}
                    />
                  ) : null;
                })}
                {series.map((p, i) => {
                  const v = val(p, "resale");
                  return v != null ? <circle key={`r-${i}`} cx={x(i)} cy={y(v)} r={4.5} className={styles.resale} style={{ stroke: color }} /> : null;
                })}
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
                          {p?.clearing != null && p.spot ? `${((p.clearing / p.spot) * 100).toFixed(0)} of spot` : p?.spot ? "open" : ""}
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
