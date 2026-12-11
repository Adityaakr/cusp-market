/**
 * Integrations (template section AIv8srfiR): a one-line label over a wordmark
 * ticker with faded edges. The CUSP Framer project uses text wordmarks, not partner
 * logos: these are the rails and standards the product doc names, not partners.
 */
import { Section } from "@/components/ui/Section";
import { sectionIds } from "@/lib/site";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { Ticker } from "./product/Ticker";
import styles from "./product/Integrations.module.css";

const standards = [
  "Solana Payment Channels",
  "x402",
  "USDC",
  "SPL Token",
  "Anchor",
  "OpenAI-compatible API",
  "LiteSVM",
  "Codama",
];

export function Integrations() {
  return (
    <Section id={sectionIds.integrations} label="Integrations" className={styles.section} borderTop={false} innerClassName={sectionFrameInner}>
      <SectionFrame stars={false} />
      <div className={styles.content}>
        <p className={`t-body-15 ${styles.label}`}>Built on Solana rails and open standards</p>
        <Ticker
          label="Solana rails and open standards CUSP builds on"
          className={styles.ticker}
          gap={40}
          speed={20}
          setWidth={standards.join("").length * 12}
          items={standards.map((name) => ({
            key: name,
            node: <span className={styles.wordmark}>{name}</span>,
          }))}
        />
      </div>
    </Section>
  );
}
