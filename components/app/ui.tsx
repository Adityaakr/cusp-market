"use client";

/**
 * App primitives in the template's visual language: page headers with the
 * "[ label ]" eyebrow, white bordered panels, stat cells on 1.5px grid lines,
 * mono figures, tinted status tags and the template's appear springs.
 */
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { Badge as SiteBadge, type BadgeTone } from "@/components/ui/Badge";
import type { ComponentProps } from "react";

/** The site's Badge, plus a class per tone so tag tints stay readable on the dark theme. */
function Badge(props: ComponentProps<typeof SiteBadge>) {
  const tone = props.tone ?? "neutral";
  return <SiteBadge {...props} className={cx(props.className, styles.badgeTheme, styles[`badge-${tone}`])} />;
}
import type { Source } from "@/lib/cusp/api";
import { routeState } from "@/lib/cusp/route-state";
import { rulerLanes } from "@/lib/cusp/ruler";
import { tierHref, tierInfo } from "@/lib/cusp/tiers";
import styles from "./ui.module.css";

export { styles as ui };

export function cx(...xs: (string | false | null | undefined)[]) {
  return xs.filter(Boolean).join(" ");
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  tag,
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  tag?: ReactNode;
}) {
  // One entrance for the whole header: it is the only thing on the page that arrives.
  return (
    <motion.header
      className={styles.pageHeader}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.32, ease: [0.23, 1, 0.32, 1] }}
    >
      <div className={styles.pageHeaderText}>
        <div className={styles.titleRow}>
          <h1 className={styles.pageTitle} data-section={eyebrow}>
            {title}
          </h1>
          {tag}
        </div>
        {description ? <p className={styles.pageDescription}>{description}</p> : null}
      </div>
      {actions ? <div className={styles.pageActions}>{actions}</div> : null}
    </motion.header>
  );
}

/**
 * Layout wrapper kept for the screens' structure. Product screens don't reveal on
 * scroll: content is there when the page is, so `i` and `y` are accepted and ignored.
 */
export function Rise({ children, className }: { children: ReactNode; i?: number; className?: string; y?: number }) {
  return <div className={className}>{children}</div>;
}

/** A page section: title on the left, one line of context on the right, then the content. */
export function SectionHead({ title, aside, actions, id }: { title: ReactNode; aside?: ReactNode; actions?: ReactNode; id?: string }) {
  return (
    <div className={styles.sectionHead} id={id}>
      <div className={styles.sectionHeadText}>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {aside ? <p className={styles.sectionAside}>{aside}</p> : null}
      </div>
      {actions ? <div className={styles.sectionActions}>{actions}</div> : null}
    </div>
  );
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
  flush = false,
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** No body padding (tables). */
  flush?: boolean;
  id?: string;
}) {
  return (
    <section className={cx(styles.panel, className)} id={id}>
      {title || actions ? (
        <div className={styles.panelHead}>
          <div className={styles.panelHeadText}>
            {title ? <h2 className={styles.panelTitle}>{title}</h2> : null}
            {subtitle ? <p className={styles.panelSubtitle}>{subtitle}</p> : null}
          </div>
          {actions ? <div className={styles.panelActions}>{actions}</div> : null}
        </div>
      ) : null}
      <div className={cx(flush ? styles.panelFlush : styles.panelBody, bodyClassName)}>{children}</div>
    </section>
  );
}

/** Number that springs to its new value. */
export function AnimatedNumber({ value, format }: { value: number; format: (n: number) => string }) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(value);
  const text = useTransform(mv, (v) => format(v));
  useEffect(() => {
    if (reduce) {
      mv.set(value);
      return;
    }
    const c = animate(mv, value, { type: "spring", duration: 0.9, bounce: 0 });
    return () => c.stop();
  }, [value, mv, reduce]);
  return <motion.span>{text}</motion.span>;
}

export function StatGrid({ children, cols = 4 }: { children: ReactNode; cols?: 3 | 4 | 5 | 6 }) {
  return <div className={cx(styles.statGrid, styles[`cols${cols}`])}>{children}</div>;
}

export function Stat({
  label,
  value,
  format,
  hint,
  words = false,
}: {
  label: string;
  value: number | string | null | undefined;
  /** The value is words, not a figure: smaller, and it wraps instead of being cut. */
  words?: boolean;
  format?: (n: number) => string;
  hint?: ReactNode;
  i?: number;
}) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span className={cx(styles.statValue, words && styles.statWords)}>
        {value == null ? (
          <Skeleton w={90} h={26} />
        ) : typeof value === "number" && format ? (
          <AnimatedNumber value={value} format={format} />
        ) : (
          value
        )}
      </span>
      {hint ? <span className={styles.statHint}>{hint}</span> : null}
    </div>
  );
}

export function Skeleton({ w = "100%", h = 12, className }: { w?: number | string; h?: number; className?: string }) {
  return <span className={cx(styles.skeleton, className)} style={{ width: w, height: h }} aria-hidden="true" />;
}

/** A verification tier, linked to what it proves and what it does not (docs/spec.md section 6). */
export function TierTag({ tier, link = true }: { tier: string | null | undefined; link?: boolean }) {
  if (!tier) return <span className={styles.muted}>—</span>;
  const t = tierInfo(tier);
  const tone: BadgeTone = t.tier === "re-executed" ? "green" : t.tier === "audited" ? "blue" : t.tier === "metered" ? "violet" : t.tier === "upstream-attested" ? "yellow" : "neutral";
  const badge = (
    <Badge variant="tag" tone={tone} mono>
      {t.label}
    </Badge>
  );
  return link ? (
    <Link href={tierHref(t.tier)} className={styles.tierLink} title={`Proves: ${t.proves} Does not prove: ${t.doesNotProve}`}>
      {badge}
    </Link>
  ) : (
    badge
  );
}

/** "live" or "sample" for a block of data, so sample figures are never read as the network's. */
export function SourceTag({ source }: { source: Source | undefined }) {
  if (!source) return null;
  return source === "live" ? (
    <Badge variant="tag" tone="neutral" mono className={styles.liveTag}>
      Live
    </Badge>
  ) : (
    <Badge variant="tag" tone="yellow" mono>
      Sample data
    </Badge>
  );
}

const STATUS_TONE: Record<string, BadgeTone> = { active: "green", probation: "yellow", registered: "blue", suspended: "red", unregistered: "neutral", exiting: "neutral", ok: "green", error: "red", operational: "green", degraded: "yellow", down: "red" };

export function StatusTag({ status, label }: { status: string; label?: string }) {
  return (
    <Badge variant="tag" tone={STATUS_TONE[status] ?? "neutral"} mono>
      {label ?? status}
    </Badge>
  );
}

/** Whether an endpoint gets traffic: green only when it does. */
export function RouteTag({ e }: { e: Parameters<typeof routeState>[0] }) {
  const s = routeState(e);
  return (
    <Badge variant="tag" tone={s.tone} mono>
      {s.label}
    </Badge>
  );
}

/** Why an endpoint gets no traffic: its own full-width row under the endpoint's, so a long reason wraps and never widens the table. */
export function RouteReasonRow({ e, cols }: { e: Parameters<typeof routeState>[0]; cols: number }) {
  const { reason } = routeState(e);
  return reason ? (
    <tr className={styles.reasonRow}>
      <td colSpan={cols}>
        <p>{reason}</p>
      </td>
    </tr>
  ) : null;
}

/** A code sample with a copy button. */
export function CodeBlock({ code, label, onCopy }: { code: string; label?: string; onCopy?: (code: string) => void }) {
  return (
    <div className={styles.codeBlock}>
      {label || onCopy ? (
        <div className={styles.codeHead}>
          <span className={styles.codeLabel}>{label}</span>
          {onCopy ? (
            <button type="button" className={styles.codeCopy} onClick={() => onCopy(code)}>
              Copy
            </button>
          ) : null}
        </div>
      ) : null}
      <pre className={styles.code}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Pass / fail / not run rows, for receipt checks and admission results. */
export function CheckList({ rows }: { rows: { key: string; label: ReactNode; ok: boolean | null; detail?: ReactNode }[] }) {
  return (
    <ul className={styles.checks}>
      {rows.map((r) => (
        <li key={r.key} className={styles.check}>
          <span className={cx(styles.checkMark, r.ok === true && styles.checkOk, r.ok === false && styles.checkBad)} aria-label={r.ok === true ? "passed" : r.ok === false ? "failed" : "not run"}>
            {r.ok === true ? "✓" : r.ok === false ? "✕" : "–"}
          </span>
          <span className={styles.checkText}>
            <span className={styles.checkLabel}>{r.label}</span>
            {r.detail ? <span className={styles.checkDetail}>{r.detail}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** An error box with a retry, for any query that failed. */
export function ErrorNote({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className={styles.errorBox} role="alert">
      <span>{error.message}</span>
      {onRetry ? <MiniButton onClick={onRetry}>Retry</MiniButton> : null}
    </div>
  );
}

export function Meter({ value, max, tone = "black", label }: { value: number; max: number; tone?: "black" | "blue" | "green" | "red"; label?: string }) {
  const pct = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <span className={styles.meter} role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
      <motion.span
        className={cx(styles.meterFill, styles[`meter-${tone}`])}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: pct }}
        transition={{ type: "spring", duration: 0.9, bounce: 0 }}
      />
    </span>
  );
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <label className={styles.field} htmlFor={htmlFor}>
      <span className={styles.fieldLabel}>{label}</span>
      {children}
      {hint ? <span className={styles.fieldHint}>{hint}</span> : null}
    </label>
  );
}

export function Input({ suffix, className, ...props }: InputHTMLAttributes<HTMLInputElement> & { suffix?: string }) {
  return (
    <span className={cx(styles.inputWrap, className)}>
      <input className={styles.input} {...props} />
      {suffix ? <span className={styles.inputSuffix}>{suffix}</span> : null}
    </span>
  );
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cx(styles.inputWrap, styles.selectWrap, className)}>
      <select className={styles.input} {...props}>
        {children}
      </select>
    </span>
  );
}

/** The template's segmented tab group. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className={styles.segmented} role="tablist" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          className={cx(styles.segment, o.value === value && styles.segmentActive)}
          onClick={() => onChange(o.value)}
        >
          {o.value === value ? <motion.span layoutId={`seg-${label}`} className={styles.segmentPill} transition={{ type: "spring", duration: 0.4, bounce: 0.1 }} /> : null}
          <span className={styles.segmentLabel}>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.empty}>
      <p className={styles.emptyTitle}>{title}</p>
      {children ? <p className={styles.emptyBody}>{children}</p> : null}
      {action ? <div className={styles.emptyAction}>{action}</div> : null}
    </div>
  );
}

export function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className={styles.kv}>
      {rows.map(([k, v], i) => (
        <div key={i} className={styles.kvRow}>
          <dt className={styles.kvKey}>{k}</dt>
          <dd className={cx(styles.kvValue, "t-mono")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Small action button for tables and panels (outline or solid). */
export function MiniButton({
  children,
  onClick,
  disabled,
  solid,
  type = "button",
  busy,
  title,
  danger,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  solid?: boolean;
  /** Cannot be undone: red text. */
  danger?: boolean;
  type?: "button" | "submit";
  busy?: boolean;
  title?: string;
}) {
  return (
    <button
      type={type}
      className={cx(styles.mini, solid && styles.miniSolid, danger && styles.miniDanger)}
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      aria-busy={busy || undefined}
    >
      {busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

/** MiniButton styling on a link. */
export function MiniLink({ href, children, solid }: { href: string; children: ReactNode; solid?: boolean }) {
  return (
    <Link href={href} className={cx(styles.mini, solid && styles.miniSolid)}>
      {children}
      {solid ? (
        <span className={styles.arrow} aria-hidden="true">
          →
        </span>
      ) : null}
    </Link>
  );
}

/** Full-size action button matching the template's Main Button, with a busy state. */
export function ActionButton({
  children,
  onClick,
  disabled,
  busy,
  variant = "primary",
  type = "button",
  full,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: "primary" | "secondary";
  type?: "button" | "submit";
  full?: boolean;
}) {
  return (
    <button
      type={type}
      className={cx(styles.action, styles[`action-${variant}`], full && styles.actionFull)}
      onClick={onClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      <span className={styles.roll}>
        <span className={styles.rollTrack}>
          <span className={styles.rollLine}>
            {busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
            {children}
          </span>
          <span className={styles.rollLine} aria-hidden="true">
            {busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
            {children}
          </span>
        </span>
      </span>
    </button>
  );
}

export function Note({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warn" | "info" }) {
  return <p className={cx(styles.note, styles[`note-${tone}`])}>{children}</p>;
}

/* ---------------------------------------------------------------
 * Ticket parts: the order explained in one sentence, quick-pick
 * chips, and the consequences of the button printed under it.
 * ------------------------------------------------------------- */

/** One sentence that says what this order does, above the fields. */
export function Explainer({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.explainer}>
      <p className={styles.explainerTitle}>{title}</p>
      {children ? <p className={styles.explainerBody}>{children}</p> : null}
    </div>
  );
}

/** Quick-pick values for a field: each chip shows the value and, optionally, what it means. */
export function Chips<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: ReactNode; sub?: ReactNode }[];
  value: T | null;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className={styles.chips} role="group" aria-label={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={String(o.value)} type="button" className={cx(styles.chip, on && styles.chipOn)} aria-pressed={on} onClick={() => onChange(o.value)}>
            <span className={styles.chipLabel}>{o.label}</span>
            {o.sub ? <span className={styles.chipSub}>{o.sub}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** What happens when you press the button: printed right under it, small and aligned. */
export function Consequences({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className={styles.consequences}>
      {rows.map(([k, v], i) => (
        <div key={i} className={styles.consequence}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A signed change shown as a small tinted figure: "▲ 12%". Direction comes from the sign. */
export function Delta({ value, digits = 0, invert = false }: { value: number | null | undefined; digits?: number; invert?: boolean }) {
  if (value == null || !Number.isFinite(value)) return null;
  const up = value > 0;
  const flat = Math.abs(value) < 0.0005;
  const good = flat ? null : invert ? !up : up;
  return (
    <span className={cx(styles.delta, good === true && styles.deltaPos, good === false && styles.deltaNeg)}>
      <span aria-hidden="true">{flat ? "–" : up ? "▲" : "▼"}</span>
      {`${Math.abs(value * 100).toFixed(digits)}%`}
    </span>
  );
}

/**
 * Where a span of time sits inside a range, as a bar on a track with an optional
 * "now" marker: the auction phases, a delivery window, a claim's life.
 */
export function MiniTimeline({
  from,
  to,
  start,
  end,
  now,
  tone = "ink",
  label,
}: {
  from: number;
  to: number;
  start: number;
  end: number;
  now?: number;
  tone?: "ink" | "info" | "pos" | "sealed";
  label?: string;
}) {
  const span = Math.max(1, to - from);
  const clamp = (x: number) => Math.min(1, Math.max(0, (x - from) / span));
  const left = clamp(start);
  const width = Math.max(0.02, clamp(end) - left);
  return (
    <span className={styles.timeline} role="img" aria-label={label}>
      <span className={cx(styles.timelineBar, styles[`timeline-${tone}`])} style={{ left: `${left * 100}%`, width: `${width * 100}%` }} />
      {now != null && now >= from && now <= to ? <span className={styles.timelineNow} style={{ left: `${clamp(now) * 100}%` }} /> : null}
    </span>
  );
}

/** Round scales with their minor and labelled steps, in ms. */
const RULER_SCALES: [max: number, step: number, major: number][] = [
  [100, 5, 25],
  [250, 10, 50],
  [500, 25, 100],
  [1000, 50, 250],
  [2000, 100, 500],
  [5000, 250, 1000],
  [10_000, 500, 2500],
  [30_000, 1000, 5000],
  [60_000, 2500, 10_000],
  [120_000, 5000, 30_000],
];

/** Seconds with hundredths, the timing-screen way: 0.28 s, 12.40 s. */
export function splitTime(msValue: number): string {
  return `${(msValue / 1000).toFixed(2)} s`;
}

/**
 * Time runs left to right: a millisecond scale with ticks, split marks in ink and the finish line in timing red at the
 * measured figure. The scale picks the smallest round range that holds every mark.
 */
/** Rows below the rule for mark labels that would otherwise overlap; each row is this many px lower. */
const RULER_LANE_PX = 18;


export function TimingRuler({ marks, label, caption }: { marks: { at: number; label: string; finish?: boolean; slow?: boolean }[]; label: string; caption?: ReactNode }) {
  const valid = marks.filter((m) => Number.isFinite(m.at) && m.at >= 0).sort((a, b) => a.at - b.at);
  const scaleRef = useRef<HTMLDivElement>(null);
  const [lanes, setLanes] = useState<Record<string, number>>({});
  const key = valid.map((m) => `${m.label}:${Math.round(m.at)}`).join("|");

  // Measure the rendered labels and stack any that would overlap; again whenever the scale changes width.
  useLayoutEffect(() => {
    const el = scaleRef.current;
    if (!el) return;
    const place = () => {
      const labels = [...el.querySelectorAll<HTMLElement>("[data-sublabel]")];
      const boxes = labels.map((b) => {
        const r = b.getBoundingClientRect();
        return { left: r.left, right: r.right, name: b.dataset.sublabel! };
      });
      const next = rulerLanes(boxes).map((l) => Math.min(l, 3));
      const out: Record<string, number> = {};
      boxes.forEach((b, i) => (out[b.name] = next[i]!));
      setLanes((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
    };
    place();
    // Re-place only when the scale's width changes, at most once a frame.
    let width = el.clientWidth;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [key]);

  if (valid.length === 0) return null;
  const top = Math.max(...valid.map((m) => m.at));
  const [max, step, major] = RULER_SCALES.find(([m]) => m >= top * 1.08) ?? RULER_SCALES[RULER_SCALES.length - 1];
  const ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
  const pos = (v: number) => `${Math.min(1, v / max) * 100}%`;
  const fmt = (v: number) => (max >= 2000 ? `${+(v / 1000).toFixed(2)}s` : `${Math.round(v)}`);
  const deepest = Math.max(0, ...valid.filter((m) => !m.finish).map((m) => lanes[m.label] ?? 0));
  // A tick's number sits just right of its tick, in the finish line's row: drop it where the finish line would cross it.
  const finishAt = valid.find((m) => m.finish)?.at;
  const finishOn = (t: number) => finishAt != null && finishAt >= t - max * 0.01 && finishAt <= t + max * 0.06;
  return (
    <figure className={styles.ruler} data-sub={valid.some((m) => !m.finish) || undefined}>
      <div
        ref={scaleRef}
        className={styles.rulerScale}
        style={deepest ? { marginBottom: 30 + deepest * RULER_LANE_PX } : undefined}
        role="img"
        aria-label={`${label}: ${valid.map((m) => `${m.label} ${Math.round(m.at)} ms`).join(", ")}`}
      >
        {ticks.map((t, i) => (
          <span key={i} className={styles.rulerTick} style={{ left: pos(t) }} data-major={t % major === 0 || undefined} data-last={i === ticks.length - 1 || undefined}>
            {t % major === 0 && !finishOn(t) ? <b>{fmt(t)}</b> : null}
          </span>
        ))}
        {valid.map((m) => {
          const lane = m.finish ? 0 : (lanes[m.label] ?? 0);
          return (
            <span
              key={m.label}
              className={cx(styles.rulerMark, m.finish && styles.rulerFinish)}
              data-speed={m.slow === undefined ? undefined : m.slow ? "slow" : "ok"}
              style={{ left: pos(m.at), zIndex: m.finish ? 5 : 4 - lane, ...(lane ? { "--lane": lane } : {}) } as CSSProperties}
              data-lane={lane || undefined}
              data-flip={m.at / max > 0.55 || undefined}
            >
              <b data-sublabel={m.finish ? undefined : m.label}>
                {m.label} {m.at >= 1000 ? splitTime(m.at) : `${Math.round(m.at)} ms`}
              </b>
            </span>
          );
        })}
      </div>
      {caption ? <figcaption className={styles.rulerCaption}>{caption}</figcaption> : null}
    </figure>
  );
}
