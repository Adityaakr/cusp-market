/** Privacy policy and terms: the page header, then the text in a readable column, then the closing band. */
import { ClosingBand } from "@/components/pages/ClosingBand";
import { PageBody, PageHeader } from "./PageHeader";
import type { LegalDoc } from "./legal";
import styles from "./LegalPage.module.css";

export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <>
      <PageHeader label={doc.eyebrow} title={doc.title} description={doc.subtitle} />
      <PageBody narrow>
        <article className={styles.body}>
          {doc.blocks.map((block, i) => {
            if ("h" in block)
              return (
                <h2 key={i} className={styles.h}>
                  {block.h}
                </h2>
              );
            if ("ul" in block)
              return (
                <ul key={i} className={styles.ul}>
                  {block.ul.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              );
            return (
              <p key={i} className={styles.p}>
                {block.p}
              </p>
            );
          })}
        </article>
      </PageBody>
      <ClosingBand />
    </>
  );
}
