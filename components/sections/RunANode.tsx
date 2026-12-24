/**
 * Run a node (the CUSP section the template does not have, placed right after Integrations):
 * how anyone becomes a provider without a listing process (docs/spec.md sections 5, 8, 9 and 12).
 * Built from two native template patterns: one Examples card (cusp-node, with a mockup) over a
 * Features-style card grid for the steps after it.
 *
 * Status rule: "Available" works against the public API and program today; "Building" is being built now;
 * "Planned" is not started. Nothing here is on mainnet.
 */
import { Appear } from "@/components/ui/Appear";
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { AgentSetup } from "./node/AgentSetup";
import { NodeSetup } from "./node/NodeSetup";
import { NodeMock, mockupSize } from "./product/mockups/Mockups";
import { PixelIcon, pixelTone, type PixelIconName } from "./product/PixelIcon";
import { ScaleToFit } from "./product/ScaleToFit";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { ShowcaseCard } from "./product/ShowcaseCard";
import cardStyles from "./product/ShowcaseCard.module.css";
import examplesStyles from "./product/Examples.module.css";
import styles from "./product/OpenMarketplace.module.css";

type Status = "Available" | "Building" | "Planned";

function StatusPill({ status }: { status: Status }) {
  return (
    <span className={cardStyles.status}>
      {status}
    </span>
  );
}

const steps: {
  icon: PixelIconName;
  color: string;
  title: string;
  body: string;
  note: string;
  status: Status;
}[] = [
  {
    icon: 4,
    color: pixelTone.green,
    title: "Stake and prices on chain",
    body: "One transaction registers your provider with a stake and its receipt keys. One more posts each model’s price per 1M input, output and cached tokens. The gateway bills at the posted version.",
    note: "Prices sent by the node itself are ignored. The chain is the price list.",
    status: "Available",
  },
  {
    icon: 1,
    color: pixelTone.violet,
    title: "Automated admission",
    body: "Health, model list, streaming, tool calls, canaries against the reference band, token-count parity and a throughput run. Pass and you start on probation. Fail and the reasons are public.",
    note: "An unregistered node can see its admission results before it stakes.",
    status: "Building",
  },
  {
    icon: 2,
    color: pixelTone.blue,
    title: "Probation, then full routing",
    body: "New providers route at half score, with spend capped at 20 times their stake per day, until 7 days, 1,000 organic requests and 5 distinct buyers have passed.",
    note: "CUSP’s own house nodes yield share to outside providers at equal score and price.",
    status: "Building",
  },
  {
    icon: 3,
    color: pixelTone.yellow,
    title: "Paid after every response",
    body: "When a response passes the receipt checks, the gateway signs your next cumulative voucher on a payment channel it funds. Settle whenever you like: settling is permissionless.",
    note: "If the gateway stops signing, you stop serving: your exposure is about one request.",
    status: "Building",
  },
  {
    icon: 2,
    color: pixelTone.violet,
    title: "A reputation that travels",
    body: "Your daily score is a leaf under a root posted on chain, so anyone can check it without trusting CUSP’s website, and it can be mirrored to the Solana Agent Registry.",
    note: "The registry mirror is optional and comes after the score roots.",
    status: "Planned",
  },
];

export function RunANode() {
  return (
    <Section id={sectionIds.node} label="Run a node" innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={examplesStyles.content}>
        <SectionHeader
          eyebrow="run a node"
          title={
            <>
              Anyone can serve. <br />
              No listing process.
            </>
          }
          description={
            <>
              One command puts a GPU or a Mac on the market.
              <br className={examplesStyles.br} /> Admission is a published rule set, not a person.
            </>
          }
        />
        <NodeSetup />
        <AgentSetup />

        <ul className={cardStyles.list}>
          <ShowcaseCard
            icon={3}
            iconColor={pixelTone.blue}
            title="cusp-node"
            body="Run cusp-node in front of vLLM, SGLang, llama.cpp, Ollama or MLX. It makes a receipt key, pins your model’s manifest from Hugging Face and dials out to the gateway, so you need no domain, tunnel or open port."
            tags={["macOS", "Linux", "Docker", "Cloud GPU"]}
            caption="Dials out, no open port"
            status={<StatusPill status="Available" />}
            imageLabel="cusp-node connected to the CUSP gateway over an outbound WebSocket, serving three models with on-chain offers, with admission checks and per-response earnings."
            image={
              <ScaleToFit
                width={mockupSize.example.width}
                height={mockupSize.example.height}
                fit="width"
                align="bottom"
                max={1.1}
              >
                <NodeMock />
              </ScaleToFit>
            }
          />
        </ul>

        <ul className={styles.grid}>
          {steps.map((item, i) => (
            <Appear key={item.title} as="li" y={40} delay={(i % 3) * 0.1} className={styles.cell}>
              <CornerBrackets />
              <article className={styles.card}>
                <div className={styles.iconRow}>
                  <PixelIcon name={item.icon} size={32} color={item.color} />
                  <StatusPill status={item.status} />
                </div>
                <div className={styles.copy}>
                  <h3 className="t-title-24">{item.title}</h3>
                  <p className={`t-body-15 ${styles.body}`}>{item.body}</p>
                  <p className="t-body-12">{item.note}</p>
                </div>
              </article>
            </Appear>
          ))}
        </ul>
      </div>
    </Section>
  );
}
