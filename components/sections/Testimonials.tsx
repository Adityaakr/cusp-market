/**
 * Testimonials section (template section Q1tL44MK7).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.testimonials) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function Testimonials() {
  return (
    <Section id={sectionIds.testimonials} label="Testimonials">
      <SectionPlaceholder name="Testimonials" />
    </Section>
  );
}
