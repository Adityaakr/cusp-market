/**
 * How It Works section (template section dv5Lyiz0v).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.howItWorks) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function HowItWorks() {
  return (
    <Section id={sectionIds.howItWorks} label="How It Works">
      <SectionPlaceholder name="How It Works" />
    </Section>
  );
}
