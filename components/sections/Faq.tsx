/**
 * FAQ (template section FgN_P_asw): two columns of three FAQ cards, with the
 * CUSP Framer project's six questions. Cards appear in view: y 50, spring 0.7s / bounce 0.1.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { FrameLines } from "./market/FrameLines";
import { InView } from "./market/InView";
import { springFaq } from "./market/motion";
import frame from "./market/frame.module.css";
import { faqColumns, faqCopy } from "./faq/data";
import { FaqCard } from "./faq/FaqCard";
import styles from "./faq/Faq.module.css";

export function Faq() {
  return (
    <Section
      id={sectionIds.faq}
      label="Frequently asked questions"
      lines="both"
      className={`${frame.section} ${styles.section}`}
      innerClassName={frame.inner}
    >
      <FrameLines />
      <div className={frame.content}>
        <SectionHeader
          eyebrow={faqCopy.eyebrow}
          title={
            <>
              {faqCopy.titleLines[0]} <br />
              {faqCopy.titleLines[1]}
            </>
          }
          description={
            <>
              {faqCopy.descriptionLines[0]} <br className={frame.wideBreak} />
              {faqCopy.descriptionLines[1]}
            </>
          }
        />
        <div className={styles.columns}>
          {faqColumns.map((column, c) => (
            <div key={c} className={styles.column}>
              {column.map((item) => (
                <InView key={item.id} y={50} transition={springFaq} amount={0.5}>
                  <FaqCard item={item} />
                </InView>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}
