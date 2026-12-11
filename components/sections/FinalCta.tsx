/**
 * Final CTA section (template section Nl0qDHEcm).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.finalCta) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function FinalCta() {
  return (
    <Section id={sectionIds.finalCta} label="Final CTA">
      <SectionPlaceholder name="Final CTA" />
    </Section>
  );
}
