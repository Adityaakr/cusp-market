/**
 * Pricing (template section ZUoUQ3yvf), rebuilt as CUSP's price split: the provider's
 * own price, plus the 2% CUSP fee and the 1% developer share (docs/spec.md section 3).
 * The Example view prices the Results section's illustrative day, marked as such.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { FrameLines } from "./market/FrameLines";
import frame from "./market/frame.module.css";
import { pricingCopy } from "./pricing/data";
import { LiveCatalogue } from "./pricing/LiveCatalogue";
import { PricingCards } from "./pricing/PricingCards";

export function Pricing() {
  return (
    <Section id={sectionIds.pricing} label="Pricing" className={frame.section} innerClassName={frame.inner}>
      <FrameLines />
      <div className={frame.content}>
        <SectionHeader
          eyebrow={pricingCopy.eyebrow}
          title={
            <>
              {pricingCopy.titleLines[0]} <br />
              {pricingCopy.titleLines[1]}
            </>
          }
          description={
            <>
              {pricingCopy.descriptionLines[0]} <br className={frame.wideBreak} />
              {pricingCopy.descriptionLines[1]}
            </>
          }
        />
        <PricingCards />
        <LiveCatalogue />
      </div>
    </Section>
  );
}
