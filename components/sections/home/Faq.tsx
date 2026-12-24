/**
 * FAQ (anchor #faq): the questions people ask first, answered from docs/spec.md (faq/data.ts). Native disclosure
 * elements, so every answer is in the page and works without script.
 */
import { faqColumns, faqCopy } from "@/components/sections/faq/data";
import { sectionIds } from "@/lib/site";
import shell from "./shell.module.css";
import styles from "./Faq.module.css";

export function Faq() {
  const items = faqColumns.flat();
  return (
    <section className={`${shell.section} ${shell.band}`} id={sectionIds.faq} aria-labelledby="faq-title">
      <div className={`${shell.container} ${styles.grid}`}>
        <div className={styles.head}>
          <p className={shell.label}>
            <span className={shell.split}>S08</span>
            Questions
          </p>
          <h2 id="faq-title" className={shell.title}>
            {faqCopy.titleLines.join(" ")}
          </h2>
          <p className={shell.note}>
            More in the <a href="/docs">docs</a>.
          </p>
        </div>
        <div className={styles.list}>
          {items.map((q) => (
            <details key={q.id} className={styles.item} open={q.defaultOpen}>
              <summary>
                {q.question}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M2 8h12M8 2v12" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </summary>
              <p>{q.answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
