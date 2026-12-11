"use client";

/**
 * App primitives in the template's visual language: page headers with the
 * "[ label ]" eyebrow, white bordered panels, stat cells on 1.5px grid lines,
 * mono figures, tinted status tags and the template's appear springs.
 */
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import Link from "next/link";
import { useEffect, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Eyebrow } from "@/components/ui/Eyebrow";
import type { BidStatus, BlockStatus } from "@/lib/cusp";
import { springAppear } from "@/lib/tokens";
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
  return (
    <header className={styles.pageHeader}>
      <div className={styles.pageHeaderText}>
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={springAppear} className={styles.eyebrowRow}>
          <Eyebrow>{eyebrow}</Eyebrow>
          {tag}
        </motion.div>
        <motion.h1
          className={cx("t-h2", styles.pageTitle)}
          initial={{ opacity: 0, y: 40 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...springAppear, delay: 0.1 }}
        >
          {title}
        </motion.h1>
        {description ? (
          <motion.p
            className={cx("t-body-16", styles.pageDescription)}
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...springAppear, delay: 0.15 }}
          >
            {description}
          </motion.p>
        ) : null}
      </div>
      {actions ? (
        <motion.div
          className={styles.pageActions}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...springAppear, delay: 0.2 }}
        >
          {actions}
        </motion.div>
      ) : null}
    </header>
  );
}

/** Scroll-in wrapper with the template spring; `i` staggers by 0.06s. */
export function Rise({ children, i = 0, className, y = 20 }: { children: ReactNode; i?: number; className?: string; y?: number }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.05 }}
      transition={{ ...springAppear, delay: Math.min(i, 8) * 0.06 }}
    >
      {children}
    </motion.div>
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
            {title ? <h2 className={cx("t-title-20", styles.panelTitle)}>{title}</h2> : null}
            {subtitle ? <p className={cx("t-body-14", styles.panelSubtitle)}>{subtitle}</p> : null}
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
  i = 0,
}: {
  label: string;
  value: number | string | null | undefined;
  format?: (n: number) => string;
  hint?: ReactNode;
  i?: number;
}) {
  return (
    <motion.div
      className={styles.stat}
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...springAppear, delay: 0.1 + i * 0.05 }}
    >
      <span className={cx("t-metric-label", styles.statLabel)}>{label}</span>
      <span className={styles.statValue}>
        {value == null ? (
          <Skeleton w={90} h={26} />
        ) : typeof value === "number" && format ? (
          <AnimatedNumber value={value} format={format} />
        ) : (
          value
        )}
      </span>
      {hint ? <span className={cx("t-body-14", styles.statHint)}>{hint}</span> : null}
    </motion.div>
  );
}

export function Skeleton({ w = "100%", h = 12, className }: { w?: number | string; h?: number; className?: string }) {
  return <span className={cx(styles.skeleton, className)} style={{ width: w, height: h }} aria-hidden="true" />;
}

const BLOCK_STATUS: Record<BlockStatus, { label: string; tone: BadgeTone }> = {
  commit: { label: "sealed bids", tone: "violet" },
  reveal: { label: "reveal", tone: "yellow" },
  delivering: { label: "delivering", tone: "blue" },
  settled: { label: "settled", tone: "neutral" },
  unsold: { label: "unsold", tone: "red" },
};

export function BlockStatusTag({ status, upcoming }: { status: BlockStatus; upcoming?: boolean }) {
  const s = BLOCK_STATUS[status];
  return (
    <Badge variant="tag" tone={upcoming ? "green" : s.tone} mono icon={<span className={styles.tagDot} />}>
      {upcoming ? "cleared · window opens" : s.label}
    </Badge>
  );
}

const BID_STATUS: Record<BidStatus, { label: string; tone: BadgeTone }> = {
  committed: { label: "sealed", tone: "violet" },
  revealed: { label: "revealed", tone: "yellow" },
  won: { label: "won", tone: "green" },
  partial: { label: "partly filled", tone: "green" },
  lost: { label: "not filled", tone: "neutral" },
  expired: { label: "not revealed", tone: "red" },
};

export function BidStatusTag({ status }: { status: BidStatus }) {
  const s = BID_STATUS[status];
  return (
    <Badge variant="tag" tone={s.tone} mono>
      {s.label}
    </Badge>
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
      <span className={cx("t-body-14", styles.fieldLabel)}>{label}</span>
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
      <p className="t-title-20">{title}</p>
      {children ? <p className={cx("t-body-14", styles.emptyBody)}>{children}</p> : null}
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
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  solid?: boolean;
  type?: "button" | "submit";
  busy?: boolean;
  title?: string;
}) {
  return (
    <button
      type={type}
      className={cx(styles.mini, solid && styles.miniSolid)}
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
  return <p className={cx("t-body-14", styles.note, styles[`note-${tone}`])}>{children}</p>;
}
