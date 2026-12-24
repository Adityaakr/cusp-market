"use client";

/**
 * The verifier's admission reports, one full-width card per model: a summary row with the headline figures, failed
 * checks first with what to fix, then the passed checks in labelled groups across the card.
 */
import type { ReactNode } from "react";
import { columns, reportView, type CheckView } from "@/lib/cusp/admission-view";
import type { ApiAdmission } from "@/lib/cusp/api-types";
import { dateTime, hexShort } from "@/lib/cusp/format";
import { useCopy } from "../api";
import { StatusTag, cx, ui } from "../ui";
import styles from "./AdmissionReports.module.css";

export function AdmissionReports({ reports }: { reports: ApiAdmission[] }) {
  return (
    <div className={styles.reports}>
      {reports.map((r) => (
        <Report key={`${r.model}@${r.manifestRoot}`} r={r} />
      ))}
    </div>
  );
}

function Report({ r }: { r: ApiAdmission }) {
  const copy = useCopy();
  const v = reportView(r);
  const figures = [{ label: "Checks passed", value: `${v.passed}/${v.total}` }, ...v.figures];
  return (
    <article className={styles.report}>
      <header className={styles.head}>
        <div className={styles.who}>
          <div className={styles.title}>
            <h3 className={styles.model}>{r.model}</h3>
            <StatusTag status={r.passed ? "ok" : "error"} label={r.passed ? "passed" : "failed"} />
          </div>
          <p className={styles.meta}>
            <span>{dateTime(r.at)}</span>
            <span title={r.manifestRoot}>
              manifest <span className={ui.mono}>{hexShort(r.manifestRoot)}</span>
              <button type="button" className={styles.copy} onClick={() => copy(r.manifestRoot, "Manifest hash copied")} aria-label="Copy manifest hash">
                Copy
              </button>
            </span>
          </p>
        </div>
        <dl className={styles.figures}>
          {figures.map((f) => (
            <div key={f.label} className={styles.figure}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      </header>

      {v.failed.length ? (
        <section className={styles.failed}>
          <h4 className={styles.groupLabel}>{v.failed.length === 1 ? "Failed check" : `${v.failed.length} failed checks`}</h4>
          <ul>
            {v.failed.map((c) => (
              <Check key={c.key} c={c} />
            ))}
          </ul>
        </section>
      ) : null}

      <div className={styles.columns}>
        {columns(v.groups).map((col) => (
          <div key={col[0]!.id} className={styles.column}>
            {col.map((g) => (
              <section key={g.id} className={styles.group}>
                <h4 className={styles.groupLabel}>{g.label}</h4>
                <ul>
                  {g.checks.map((c) => (
                    <Check key={c.key} c={c} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ))}
      </div>
    </article>
  );
}

function Check({ c }: { c: CheckView }) {
  return (
    <li className={styles.check}>
      <span className={cx(ui.checkMark, c.ok ? ui.checkOk : ui.checkBad)} role="img" aria-label={c.ok ? "passed" : "failed"}>
        {c.ok ? "✓" : "✕"}
      </span>
      <div className={styles.text}>
        <div>
          <p className={styles.label}>{c.label}</p>
          {c.detail ? <p className={styles.detail}>{c.detail}</p> : null}
        </div>
        {c.fix ? (
          <p className={styles.fix}>
            <b>What to fix:</b> {withCode(c.fix)}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** The verifier writes commands in backticks. */
function withCode(text: string): ReactNode[] {
  return text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
