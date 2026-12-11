/**
 * Privacy policy and terms layout (Framer /privacy-policy and /terms-of-service):
 * inner hero, then the placeholder text in a raised card (48px padding),
 * then the Final CTA.
 */
import { FinalCta } from "@/components/sections/FinalCta";
import { InnerHero } from "./InnerHero";
import hero from "./InnerHero.module.css";
import type { LegalDoc } from "./legal";
import styles from "./LegalPage.module.css";

export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <>
      <InnerHero eyebrow={doc.eyebrow} title={doc.title} description={doc.subtitle}>
        <article className={`${hero.surfaceCard} ${styles.body}`}>
          {doc.blocks.map((block, i) => {
            if ("h" in block) return <h2 key={i} className={`t-title-24 ${styles.h}`}>{block.h}</h2>;
            if ("ul" in block)
              return (
                <ul key={i} className={`t-body-16 ${styles.ul}`}>
                  {block.ul.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              );
            return <p key={i} className={`t-body-16 ${styles.p}`}>{block.p}</p>;
          })}
        </article>
      </InnerHero>
      <FinalCta />
    </>
  );
}
