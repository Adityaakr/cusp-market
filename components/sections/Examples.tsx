/**
 * Examples (template section spxyNbBOB): three 1120 x 335 cards that alternate
 * text and framed image: the receipt, the score and the developer vault
 * (docs/spec.md sections 4, 8 and 9). Mockup values are sample data.
 */
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { ReceiptMock, ScoreMock, VaultMock, mockupSize } from "./product/mockups/Mockups";
import { pixelTone } from "./product/PixelIcon";
import { ScaleToFit } from "./product/ScaleToFit";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { ShowcaseCard } from "./product/ShowcaseCard";
import cardStyles from "./product/ShowcaseCard.module.css";
import styles from "./product/Examples.module.css";

const examples = [
  {
    icon: 1 as const,
    iconColor: pixelTone.violet,
    title: "Receipt v1",
    body: "Signed by the provider’s registered key and countersigned by the gateway: model, manifest root, quantization, engine, seed, request and response hashes, tokens and cost. Check it in a few lines of your own code.",
    tags: ["Signed", "Countersigned", "Anchored hourly"],
    caption: "Check it in your own code",
    image: <ReceiptMock />,
    imageLabel:
      "Receipt v1 for qwen/qwen3-8b: manifest root, Q4_K_M, llama.cpp; provider signature ok, request and response hashes ok, hourly anchor proof pending. Sample receipt.",
  },
  {
    icon: 2 as const,
    iconColor: pixelTone.blue,
    title: "CUSP Score",
    body: "One score per provider and model per day, from canaries, token recounts, latency and throughput over 14 days. The daily root is posted on chain, and anyone can publish a leaf with its proof.",
    tags: ["Canaries", "Recounts", "Daily root"],
    caption: "Wash traffic cannot raise it",
    image: <ScoreMock />,
    imageLabel:
      "CUSP Score card for a provider endpoint: reliability, model checks, latency and throughput over 14 days with a 7-day half-life. The daily root is posted on chain.",
  },
  {
    icon: 3 as const,
    iconColor: pixelTone.green,
    title: "Developer vault",
    body: "Each open model has a vault on chain, keyed by its weights. 1% of settled spend lands there every day, and the developer claims it with a signed cusp.json in the model’s Hugging Face repo.",
    tags: ["Vault", "cusp.json", "Royalty 0–10%"],
    caption: "Funds the next release",
    image: <VaultMock />,
    imageLabel:
      "Developer vault checklist: commit a signed cusp.json, claim checked against Hugging Face, 7-day challenge window, finalize the claim, withdraw accrued USDC.",
  },
];

export function Examples() {
  return (
    <Section id={sectionIds.examples} label="Examples" lines="both" innerClassName={sectionFrameInner}>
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
              A receipt for every request, a score for every endpoint,
              <br className={styles.br} /> and a vault for every open model.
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
