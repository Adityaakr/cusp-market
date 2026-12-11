/**
 * Use Cases section (template section uJfWhNQQy), rebuilt for CUSP.
 * Rows 001 to 003 use the CUSP Framer project's copy (the product doc's "what each side gets").
 * Rows 004 and 005 add the marketplace use cases from the product brief; neither is in the
 * product doc's build plan, so both are marked Roadmap.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { useCases } from "./story/content";
import { GridFrame } from "./story/parts";
import { Rise } from "./story/Rise";
import { UseCaseAccordion } from "./story/UseCaseAccordion";
import shell from "./story/shell.module.css";
import styles from "./story/UseCases.module.css";

export function UseCases() {
  return (
    <Section id={sectionIds.useCases} label="Use Cases" bare className={shell.shell} innerClassName={shell.inner}>
      <GridFrame corners="both" />
      <div className={shell.content}>
        <SectionHeader
          className={shell.header}
          eyebrow={useCases.eyebrow}
          title={
            <>
              {useCases.titleLines[0]} <br />
              {useCases.titleLines[1]}
            </>
          }
          description={
            <>
              {useCases.descriptionLines[0]} <br className={shell.desktopBreak} />
              {useCases.descriptionLines[1]}
            </>
          }
        />

        <div className={styles.list}>
          {useCases.items.map((item, i) => (
            <Rise key={item.number} y={50} amount={0} spring="row">
              <UseCaseAccordion item={item} defaultOpen={i === 0} />
            </Rise>
          ))}
        </div>
      </div>
    </Section>
  );
}
