/**
 * FAQ section (template section FgN_P_asw).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.faq) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function Faq() {
  return (
    <Section id={sectionIds.faq} label="FAQ">
      <SectionPlaceholder name="FAQ" />
    </Section>
  );
}
