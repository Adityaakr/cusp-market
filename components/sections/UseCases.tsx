/**
 * Use Cases section (template section uJfWhNQQy).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.useCases) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function UseCases() {
  return (
    <Section id={sectionIds.useCases} label="Use Cases">
      <SectionPlaceholder name="Use Cases" />
    </Section>
  );
}
