/**
 * Integrations (template section AIv8srfiR): a one-line label over a wordmark
 * ticker with faded edges, in text wordmarks rather than logos: the APIs, engines,
 * payment rails and standards CUSP speaks or runs on (docs/spec.md). None is a partner.
 */
import { Section } from "@/components/ui/Section";
import { sectionIds } from "@/lib/site";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { Ticker } from "./product/Ticker";
import styles from "./product/Integrations.module.css";

const standards = [
  "OpenAI SDK",
  "vLLM",
  "SGLang",
  "llama.cpp",
  "Ollama",
  "MLX",
  "Solana payment channels",
  "USDC",
  "x402",
  "MCP",
  "Hugging Face manifests",
  "Ed25519 receipts",
];

export function Integrations() {
  return (
    <Section id={sectionIds.integrations} label="Integrations" className={styles.section} lines="all" innerClassName={sectionFrameInner}>
      <SectionFrame stars={false} />
      <div className={styles.content}>
        <p className={`t-body-15 ${styles.label}`}>Works with the SDKs, engines and payment rails you already use</p>
        <Ticker
          label="APIs, engines and payment rails CUSP speaks"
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
