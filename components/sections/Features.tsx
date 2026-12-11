/**
 * Features section (template section lLy4rffpl).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.features) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function Features() {
  return (
    <Section id={sectionIds.features} label="Features">
      <SectionPlaceholder name="Features" />
    </Section>
  );
}
