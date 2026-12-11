/**
 * Integrations (template section AIv8srfiR): a one-line label over a wordmark
 * ticker with faded edges. The CUSP Framer project uses text wordmarks, not partner
 * logos: these are the rails and standards this build uses, not partners. x402 and the
 * Foundation's payment-channel program join the list when the spot rail ships (M3).
 */
import { Section } from "@/components/ui/Section";
import { sectionIds } from "@/lib/site";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { Ticker } from "./product/Ticker";
import styles from "./product/Integrations.module.css";

const standards = [
  "Payment channels",
  "USDC",
  "SPL Token",
  "Anchor",
  "OpenAI-compatible API",
  "LiteSVM",
  "Ed25519 receipts",
  "Wallet Standard",
];

export function Integrations() {
  return (
    <Section id={sectionIds.integrations} label="Integrations" className={styles.section} lines="all" innerClassName={sectionFrameInner}>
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
