/**
 * Examples (template section spxyNbBOB): three 1120 x 335 cards that alternate
 * text and framed image. Copy: CUSP Framer project. The Score mockup shows its
 * fields without values, because the product doc gives none; the Curve mockup
 * uses the doc's illustrative worked example.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { CurveMock, DemoMock, ScoreMock, mockupSize } from "./product/mockups/Mockups";
import { pixelTone } from "./product/PixelIcon";
import { ScaleToFit } from "./product/ScaleToFit";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { ShowcaseCard } from "./product/ShowcaseCard";
import cardStyles from "./product/ShowcaseCard.module.css";
import styles from "./product/Examples.module.css";

const examples = [
  {
    icon: 2 as const,
    iconColor: pixelTone.blue,
    title: "CUSP Score",
    body: "A public record per provider: share delivered, uptime, latency and spot check pass rate. A track record cannot be backdated, so logging starts before trading.",
    tags: ["Providers", "Delivery", "Reputation"],
    caption: "Logged before trading starts",
    image: <ScoreMock />,
    imageLabel:
      "CUSP Score card for a provider endpoint: share delivered, uptime, latency and spot check pass rate. Logging starts before trading.",
  },
  {
    icon: 1 as const,
    iconColor: pixelTone.violet,
    title: "CUSP Curve",
    body: "Clearing and resale prices by model and delivery month: a forward price for inference built from real prepaid trades.",
    tags: ["Forward price", "Clearing", "Resale"],
    caption: "Built from prepaid trades",
    image: <CurveMock />,
    imageLabel:
      "CUSP Curve for one open-weight model and one delivery month: spot reference $0.40, auction clearing $0.30, resale by buyer A $0.33 per 1M tokens. Illustrative values.",
  },
  {
    icon: 3 as const,
    iconColor: pixelTone.green,
    title: "Devnet demo script",
    body: "Five steps on devnet: register and bond, auction a block, redeem through an agent, resell the remainder, then miss a delivery and slash.",
    tags: ["Devnet", "Anchor", "LiteSVM"],
    caption: "One full claim lifecycle",
    image: <DemoMock />,
    imageLabel:
      "Devnet demo checklist: register and bond, auction a block, redeem through an agent, resell the remainder, miss a delivery and slash.",
  },
];

export function Examples() {
  return (
    <Section id={sectionIds.examples} label="Examples" className={styles.section} innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={styles.content}>
        <SectionHeader
          eyebrow="examples"
          title={
            <>
              What CUSP puts <br />
              on the record
            </>
          }
          description={
            <>
              A public Score per provider, a forward Curve from real trades,
              <br className={styles.br} /> and a devnet demo that runs the full claim lifecycle.
            </>
          }
        />
        <ul className={cardStyles.list}>
          {examples.map((ex, i) => (
            <ShowcaseCard
              key={ex.title}
              icon={ex.icon}
              iconColor={ex.iconColor}
              title={ex.title}
              body={ex.body}
              tags={ex.tags}
              caption={ex.caption}
              reverse={i % 2 === 1}
              imageLabel={ex.imageLabel}
              image={
                <ScaleToFit
                  width={mockupSize.example.width}
                  height={mockupSize.example.height}
                  fit="width"
                  align="bottom"
                  max={1.1}
                >
                  {ex.image}
                </ScaleToFit>
              }
            />
          ))}
        </ul>
      </div>
    </Section>
  );
}
