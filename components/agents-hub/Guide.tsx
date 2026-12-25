/**
 * The frame of /agents/buy and /agents/node: "On this page" beside the content (a menu above it on small screens),
 * and the parts both guides share: numbered quickstart steps, the run sheet as an accordion, tables that turn into
 * stacked rows when there is no room, the error table and the safety checklist.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { GuideNav } from "./GuideNav";
import { safety, type AgentStep, type ErrorRow } from "./hub";
import styles from "./Guide.module.css";

export type GuideSection = { id: string; label: string };

export function Guide({ sections, other, children }: { sections: GuideSection[]; other: { href: string; label: string }; children: ReactNode }) {
  return (
    <div className={styles.guide}>
      <aside className={styles.side}>
        <GuideNav items={sections} />
        <p className={styles.around}>
          <Link href="/agents">All of CUSP for agents</Link>
          <Link href={other.href}>{other.label}</Link>
        </p>
      </aside>
      <div className={styles.content}>{children}</div>
    </div>
  );
}

export function Part({ id, title, lede, children }: { id: string; title: string; lede?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={styles.part} aria-labelledby={`${id}-title`}>
      <header className={styles.partHead}>
        <h2 id={`${id}-title`}>{title}</h2>
        {lede ? <p>{lede}</p> : null}
      </header>
      {children}
    </section>
  );
}

export function Quickstart({ steps }: { steps: { title: string; body: ReactNode; code: ReactNode }[] }) {
  return (
    <ol className={styles.quick}>
      {steps.map((s, i) => (
        <li key={s.title}>
          <span className={styles.num} aria-hidden="true">
            {i + 1}
          </span>
          <div className={styles.quickBody}>
            <h3>{s.title}</h3>
            <p>{s.body}</p>
            {s.code}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** What the agent runs: one row per step, opening to the command and how the agent knows it worked. */
export function Steps({ steps, label }: { steps: AgentStep[]; label: string }) {
  return (
    <ol className={styles.steps} aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.title}>
          <details>
            <summary>
              <span className={styles.stepNo}>{i + 1}</span>
              <span className={styles.stepTitle}>{s.title}</span>
              {s.asks ? <span className={styles.asks}>Asks you first</span> : null}
              <Chevron />
            </summary>
            <div className={styles.stepBody}>
              <CodeWindow fit samples={[{ id: "cmd", label: s.title, lang: "sh", code: s.command, wrap: true }]} title="Command" lineNumbers={false} />
              <p>
                <b>How it knows it worked.</b> {s.check}
              </p>
            </div>
          </details>
        </li>
      ))}
    </ol>
  );
}

function Chevron() {
  return (
    <svg className={styles.chevron} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** A table that always fits: under 640px of its own width each row becomes a block with its column names. */
export function Table({ head, rows, label }: { head: string[]; rows: ReactNode[][]; label: string }) {
  return (
    <div className={styles.tableBox}>
      <table className={styles.table} aria-label={label}>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} data-label={head[j]}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Errors({ rows, label }: { rows: ErrorRow[]; label: string }) {
  return (
    <Table
      label={label}
      head={["Error", "What it means", "What to do"]}
      rows={rows.map((r) => [
        <span key="c" className={styles.code}>
          <code>{r.code}</code>
          {r.status ? <small>{r.status}</small> : null}
        </span>,
        r.means,
        r.fix,
      ])}
    />
  );
}

export function More({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className={styles.more}>
      <summary>
        {label}
        <Chevron />
      </summary>
      {children}
    </details>
  );
}

export function Safety() {
  return (
    <section id="safety" className={styles.safety} aria-labelledby="safety-title">
      <h2 id="safety-title">What every CUSP guide holds your agent to</h2>
      <ul>
        {safety.map((s) => (
          <li key={s.title}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="1.6" />
            </svg>
            <span>
              <b>{s.title}.</b> {s.body}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
