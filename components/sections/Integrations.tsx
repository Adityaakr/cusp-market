/**
 * Integrations (template section AIv8srfiR): a one-line label over a wordmark
 * ticker with faded edges: each API, engine, payment rail and standard CUSP speaks or runs on (docs/spec.md),
 * with its official mark where the owner's brand rules allow it. None is a partner.
 */
import { Section } from "@/components/ui/Section";
import { sectionIds } from "@/lib/site";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { Ticker } from "./product/Ticker";
import styles from "./product/Integrations.module.css";

type Standard = {
  name: string;
  /** Official mark shown before the name (public/logos; sources in public/logos/SOURCES.md). */
  icon?: { src: string; width: number; height: number };
  /** The file is the full lockup (mark and name), so the name is not set again beside it. */
  lockup?: { src: string; width: number; height: number };
};

/* OpenAI and x402 stay text: OpenAI's brand rules forbid using its logo without permission, and the x402
   guidelines ask to be contacted first. Ed25519 has no logo. */
const standards: Standard[] = [
  { name: "OpenAI SDK" },
  { name: "vLLM", icon: { src: "/logos/integrations/vllm.svg", width: 96, height: 96 } },
  { name: "SGLang", icon: { src: "/logos/integrations/sglang.svg", width: 596, height: 683 } },
  { name: "llama.cpp", icon: { src: "/logos/integrations/llama-cpp.svg", width: 600, height: 600 } },
  { name: "Ollama", icon: { src: "/logos/integrations/ollama.svg", width: 28, height: 28 } },
  { name: "MLX", lockup: { src: "/logos/integrations/mlx.svg", width: 433, height: 140 } },
  { name: "Solana payment channels", icon: { src: "/logos/solana-logomark.svg", width: 101, height: 88 } },
  { name: "USDC", lockup: { src: "/logos/usdc.svg", width: 1068, height: 309 } },
  { name: "x402" },
  { name: "MCP", icon: { src: "/logos/integrations/mcp.svg", width: 24, height: 24 } },
  { name: "Hugging Face manifests", icon: { src: "/logos/integrations/hugging-face.svg", width: 24, height: 24 } },
  { name: "Ed25519 receipts" },
];

const ICON = 28;

function Item({ s }: { s: Standard }) {
  if (s.lockup) {
    const h = s.name === "MLX" ? 22 : ICON;
    return (
      <span className={styles.wordmark}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={s.lockup.src} alt={s.name} height={h} width={Math.round((s.lockup.width / s.lockup.height) * h)} className={styles.logo} />
      </span>
    );
  }
  return (
    <span className={styles.wordmark}>
      {s.icon ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={s.icon.src} alt="" aria-hidden="true" height={ICON} width={Math.round((s.icon.width / s.icon.height) * ICON)} className={styles.logo} />
      ) : null}
      {s.name}
    </span>
  );
}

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
          setWidth={standards.reduce((w, s) => w + s.name.length * 12 + (s.icon ? ICON + 10 : 0) + (s.lockup ? 60 : 0), 0)}
          items={standards.map((s) => ({ key: s.name, node: <Item s={s} /> }))}
        />
      </div>
    </Section>
  );
}
