/**
 * Examples section (template section spxyNbBOB).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.examples) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function Examples() {
  return (
    <Section id={sectionIds.examples} label="Examples">
      <SectionPlaceholder name="Examples" />
    </Section>
  );
}
