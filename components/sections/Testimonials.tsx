/**
 * Testimonials (template section Q1tL44MK7), rebuilt as "Who is asking":
 * three dated, paraphrased published asks for a transferable, prepaid
 * inference instrument. They are not quotes, customers or endorsements.
 * Cards appear in view: y 96, spring 150/30, staggered 0 / 0.1 / 0.2s.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { FrameLines } from "./market/FrameLines";
import { InView } from "./market/InView";
import { springCard } from "./market/motion";
import frame from "./market/frame.module.css";
import { AskCard } from "./testimonials/AskCard";
import { asks, whoIsAsking } from "./testimonials/data";
import styles from "./testimonials/Testimonials.module.css";

export function Testimonials({ id = sectionIds.testimonials }: { id?: string }) {
  return (
    <Section id={id} label="Who is asking" className={frame.section} innerClassName={frame.inner}>
      <FrameLines />
      <div className={frame.content}>
        <SectionHeader
          eyebrow={whoIsAsking.eyebrow}
          title={
            <>
              {whoIsAsking.titleLines[0]} <br />
              {whoIsAsking.titleLines[1]}
            </>
          }
          description={
            <>
              {whoIsAsking.descriptionLines[0]} <br className={frame.desktopBreak} />
              {whoIsAsking.descriptionLines[1]}
            </>
          }
        />
        <ul className={styles.row}>
          {asks.map((ask, i) => (
            <InView key={ask.org} as="li" className={styles.item} y={96} delay={i * 0.1} transition={springCard}>
              <AskCard ask={ask} />
            </InView>
          ))}
        </ul>
      </div>
    </Section>
  );
}
