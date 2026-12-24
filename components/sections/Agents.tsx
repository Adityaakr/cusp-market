/**
 * Built for agents (a CUSP section the template does not have, placed after "one api"): how AI agents use CUSP on
 * their own, and how every part of it is readable by machines: the "Change one line, get a receipt" card (steps, a
 * code window per client and the cusp object as a receipt) over a Features-style tile grid.
 *
 * Status rule: "Available" works against the public API today; "Building" is being built now; "Planned" is not
 * started. Nothing here claims a mainnet launch.
 */
import { Appear } from "@/components/ui/Appear";
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { ChangeOneLine } from "./agents/ChangeOneLine";
import leadStyles from "./agents/ChangeOneLine.module.css";
import { PixelIcon, pixelTone, type PixelIconName } from "./product/PixelIcon";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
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

const tiles: { icon: PixelIconName; color: string; title: string; body: string; note: string; status: Status }[] = [
  {
    icon: 3,
    color: pixelTone.blue,
    title: "MCP server",
    body: "Plug CUSP into Claude, Cursor or any MCP client and call any open model as a tool, with the receipt returned alongside the answer.",
    note: "Nine tools at api.cusp.fi/mcp, nothing to install. It spends nothing until you add a key.",
    status: "Available",
  },
  {
    icon: 1,
    color: pixelTone.violet,
    title: "Solana Agent Kit plugin",
    body: "Agents built on Solana Agent Kit list models and providers, sign in with their own wallet, pay per request from credits and check every receipt, with no human in the loop.",
    note: "Signing in is a signed message. The plugin sends no transaction.",
    status: "Available",
  },
  {
    icon: 4,
    color: pixelTone.green,
    title: "Pay per request, no account",
    body: "Send a request with no key and the answer is its price. The agent pays it with one USDC transfer, or opens a payment session and signs for each answer only after its receipt checks out.",
    note: "x402 and payment sessions, on the same endpoint as everything else.",
    status: "Available",
  },
  {
    icon: 2,
    color: pixelTone.yellow,
    title: "Machine-readable everything",
    body: "The model and provider catalogue is JSON, every receipt is signed JSON an agent can check, and llms.txt and an OpenAPI 3.1 spec describe the whole API.",
    note: "GET /v1/models, /v1/providers and /v1/generation are public.",
    status: "Available",
  },
  {
    icon: 3,
    color: pixelTone.violet,
    title: "Routing in plain words",
    body: "Ask for “the fastest audited 8B under $0.20 per 1M tokens” and CUSP turns it into routing fields you can inspect before the request runs.",
    note: "Until then, set the same rules with the provider object.",
    status: "Planned",
  },
];

export function Agents() {
  return (
    <Section id={sectionIds.agents} label="Built for agents" innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={examplesStyles.content}>
        <SectionHeader
          eyebrow="for agents"
          title={
            <>
              Built for agents, <br />
              readable by machines
            </>
          }
          description={
            <>
              Agents discover models and providers on chain, pay per request in USDC without an account,
              <br className={examplesStyles.br} /> and check every answer against a signed receipt.
            </>
          }
        />

        <Appear y={40} className={leadStyles.lead}>
          <ChangeOneLine />
        </Appear>

        <ul className={styles.grid}>
          {tiles.map((item, i) => (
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
