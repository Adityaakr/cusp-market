"use client";

/**
 * One count per UTC day as thin columns: users from the baseline, CUSP's own in grey on top. Pointing at a day, or the
 * arrow keys on the focused chart, reads it out; the daily table on the page carries every value too.
 */
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { day as dayLabel, num, tokens } from "@/lib/cusp/format";
import { axisTop, both } from "@/lib/cusp/stats";
import type { Split } from "@/lib/cusp/stats-types";
import styles from "./StatsBoard.module.css";

/** A young network's few days keep a day's width instead of becoming slabs. */
const MIN_SLOTS = 14;

export function DailyChart({ title, days, single = false }: { title: string; days: { day: string; value: Split }[]; /** Users only: no second series. */ single?: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  const top = axisTop(Math.max(0, ...days.map((d) => both(d.value))));
  const slots = Math.max(MIN_SLOTS, days.length);
  const total = days.reduce((n, d) => n + both(d.value), 0);
  const cur = at === null ? undefined : days[at];
  const last = days[days.length - 1];

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.floor(((e.clientX - r.left) / r.width) * slots);
    setAt(i >= 0 && i < days.length ? i : null);
  };
  const key = (e: KeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!step || !days.length) return;
    e.preventDefault();
    setAt((i) => Math.min(days.length - 1, Math.max(0, (i ?? (step > 0 ? -1 : days.length)) + step)));
  };

  return (
    <figure className={styles.chart}>
      <figcaption className={styles.chartHead}>
        <span>{title}</span>
        <span className={styles.chartTotal}>{tokens(total)}</span>
      </figcaption>
      <div className={styles.plotRow}>
        <div className={styles.yAxis} aria-hidden="true">
          <span>{tokens(top)}</span>
          <span>{tokens(top / 2)}</span>
          <span>0</span>
        </div>
        <div
          className={styles.plot}
          role="img"
          tabIndex={0}
          aria-label={`${title} per day: ${num(total)} in ${days.length} ${days.length === 1 ? "day" : "days"}. Use the arrow keys to read each day.`}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={() => setAt(null)}
          onKeyDown={key}
          onBlur={() => setAt(null)}
          style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }}
        >
          {days.map((d, i) => (
            <div key={d.day} className={styles.slot} data-on={i === at || undefined}>
              {d.value.cusp > 0 ? <span className={styles.barCusp} style={{ height: `${(d.value.cusp / top) * 100}%` }} /> : null}
              {d.value.users > 0 ? <span className={styles.barUsers} data-under={d.value.cusp > 0 || undefined} style={{ height: `${(d.value.users / top) * 100}%` }} /> : null}
            </div>
          ))}
          {cur ? (
            <div className={styles.tip} style={(at! + 0.5) / slots < 0.5 ? { left: `${((at! + 1) / slots) * 100}%` } : { right: `${(1 - at! / slots) * 100}%` }}>
              <span>{dayLabel(cur.day)}</span>
              <span>
                <i className={styles.keyUsers} /> <b>{num(cur.value.users)}</b> users
              </span>
              {single ? null : (
                <span>
                  <i className={styles.keyCusp} /> <b>{num(cur.value.cusp)}</b> CUSP
                </span>
              )}
            </div>
          ) : null}
        </div>
      </div>
      <div className={styles.xAxis} aria-hidden="true" style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }}>
        {days[0] ? <span style={{ gridColumn: "1 / span 3" }}>{dayLabel(days[0].day)}</span> : null}
        {last && days.length > 5 ? (
          <span className={styles.xLast} style={{ gridColumn: `${days.length - 2} / span 3` }}>
            {dayLabel(last.day)}
          </span>
        ) : null}
      </div>
      <span className={styles.srOnly} aria-live="polite">
        {cur ? `${dayLabel(cur.day)}: ${num(cur.value.users)} by users${single ? "" : `, ${num(cur.value.cusp)} by CUSP`}` : ""}
      </span>
    </figure>
  );
}
