/**
 * Results section (template section eoxLm0WIX).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.results) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function Results() {
  return (
    <Section id={sectionIds.results} label="Results">
      <SectionPlaceholder name="Results" />
    </Section>
  );
}
