/**
 * Pricing (template section ZUoUQ3yvf), rebuilt as CUSP's business model:
 * 1% on resales (seller pays), 5% on primary sales (provider pays), data feeds
 * later and unpriced. The Example view shows the product doc's worked example,
 * marked illustrative. No other prices are stated.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { FrameLines } from "./market/FrameLines";
import frame from "./market/frame.module.css";
import { pricingCopy } from "./pricing/data";
import { PricingCards } from "./pricing/PricingCards";

export function Pricing() {
  return (
    <Section id={sectionIds.pricing} label="Fees" className={frame.section} innerClassName={frame.inner}>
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
      </div>
    </Section>
  );
}
