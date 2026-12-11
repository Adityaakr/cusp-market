/**
 * Features section (template section lLy4rffpl, anchor #features), rebuilt for CUSP as "the claim".
 * The header and the four claim cards use the CUSP Framer project's copy.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { features } from "./story/content";
import { GridFrame } from "./story/parts";
import { Rise } from "./story/Rise";
import { ValueCard } from "./story/ValueCard";
import shell from "./story/shell.module.css";
import styles from "./story/Features.module.css";

export function Features() {
  return (
    <Section id={sectionIds.features} label="Features" bare lines="bottom" className={shell.shell} innerClassName={shell.inner}>
      <GridFrame corners="both" />
      <div className={shell.content}>
        <SectionHeader
          className={shell.header}
          eyebrow={features.eyebrow}
          title={
            <>
              {features.titleLines[0]} <br />
              {features.titleLines[1]}
            </>
          }
          description={features.description}
        />

        <div className={styles.cards}>
          {features.cards.map((card, i) => (
            <Rise key={card.title} y={96} delay={i * 0.1} className={styles.slot}>
              <ValueCard card={card} />
            </Rise>
          ))}
        </div>

      </div>
    </Section>
  );
}
