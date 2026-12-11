/**
 * Pricing section (template section ZUoUQ3yvf).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.pricing) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function Pricing() {
  return (
    <Section id={sectionIds.pricing} label="Pricing">
      <SectionPlaceholder name="Pricing" />
    </Section>
  );
}
