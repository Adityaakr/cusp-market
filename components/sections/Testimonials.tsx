/**
 * Testimonials (template section Q1tL44MK7), rebuilt as "Verification": three tier cards, each stating
 * what the tier proves and what it does not (docs/spec.md section 6). No quotes or endorsements.
 * Cards appear in view: y 96, spring 150/30, staggered 0 / 0.1 / 0.2s.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { FrameLines } from "./market/FrameLines";
import { InView } from "./market/InView";
import { springCard } from "./market/motion";
import frame from "./market/frame.module.css";
import { tiers, verificationCopy } from "./testimonials/data";
import { TierCard } from "./testimonials/TierCard";
import styles from "./testimonials/Testimonials.module.css";

export function Testimonials({ id = sectionIds.verification }: { id?: string }) {
  return (
    <Section id={id} label="Verification" className={frame.section} innerClassName={frame.inner}>
      <FrameLines />
      <div className={frame.content}>
        <SectionHeader
          eyebrow={verificationCopy.eyebrow}
          title={
            <>
              {verificationCopy.titleLines[0]} <br />
              {verificationCopy.titleLines[1]}
            </>
          }
          description={
            <>
              {verificationCopy.descriptionLines[0]} <br className={frame.desktopBreak} />
              {verificationCopy.descriptionLines[1]}
            </>
          }
        />
        <ul className={styles.row}>
          {tiers.map((tier, i) => (
            <InView key={tier.tier} as="li" className={styles.item} y={96} delay={i * 0.1} transition={springCard}>
              <TierCard tier={tier} />
            </InView>
          ))}
        </ul>
      </div>
    </Section>
  );
}
