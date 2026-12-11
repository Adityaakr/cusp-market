/**
 * Client Logos section (template section lHJmZ_eYw).
 * Placeholder: a section worker owns this file and replaces its contents.
 * Keep the anchor id (sectionIds.clientLogos) and the <Section> shell.
 * Copy must come from the CUSP product doc: no invented claims, customers, metrics or quotes.
 */
import { Section } from "@/components/ui/Section";
import { SectionPlaceholder } from "@/components/ui/SectionPlaceholder";
import { sectionIds } from "@/lib/site";

export function ClientLogos() {
  return (
    <Section id={sectionIds.clientLogos} label="Client Logos">
      <SectionPlaceholder name="Client Logos" />
    </Section>
  );
}
