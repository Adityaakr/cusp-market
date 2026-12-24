/**
 * Built for agents (a CUSP section the template does not have, placed after "one api"): how AI agents use CUSP on
 * their own, and how every part of it is readable by machines. Built from two native template patterns: one
 * Examples-style card (copy beside a framed panel, here a tabbed code block) over a Features-style tile grid.
 *
 * Status rule: "Available" works against the public API today; "Building" is being built now; "Planned" is not
 * started. Nothing here claims a mainnet launch.
 */
import Link from "next/link";
import { Appear } from "@/components/ui/Appear";
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { apiBase, sectionIds } from "@/lib/site";
import { CodeTabs } from "./agents/CodeTabs";
import codeStyles from "./agents/CodeTabs.module.css";
import { PixelIcon, pixelTone, type PixelIconName } from "./product/PixelIcon";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import cardStyles from "./product/ShowcaseCard.module.css";
import examplesStyles from "./product/Examples.module.css";
import styles from "./product/OpenMarketplace.module.css";

type Status = "Available" | "Building" | "Planned";

function StatusPill({ status }: { status: Status }) {
  return (
    <span className={cardStyles.status}>
      <span className={cardStyles.statusDot} aria-hidden="true" />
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
    note: "Five tools, read-only until you give it a key. Runs from the repo.",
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
    body: "A session key signs cumulative vouchers on a Solana payment channel, only after the receipt checks out. The agent never pays more than it signed.",
    note: "x402 and MPP payments are built and tested, not yet on the public endpoint.",
    status: "Building",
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

        <ul className={cardStyles.list}>
          <Appear y={40} className={cardStyles.card} as="li">
            <div className={cardStyles.textCell}>
              <CornerBrackets />
              <article className={cardStyles.text}>
                <div className={cardStyles.iconRow}>
                  <PixelIcon name={3} size={32} color={pixelTone.blue} />
                  <StatusPill status="Available" />
                </div>
                <div className={cardStyles.copy}>
                  <h3 className="t-title-24">Change one line, get a receipt</h3>
                  <div className={`t-body-15 ${cardStyles.body}`}>
                    Set your OpenAI SDK’s base URL to CUSP, or give your agent the MCP server or the Agent Kit plugin. Every
                    response carries the provider’s signed receipt, so the agent can check what served it before it
                    trusts the answer.
                  </div>
                </div>
                <p className="t-body-12">
                  <Link href="/docs/agents">Agents docs</Link>
                  <span aria-hidden="true"> | </span>
                  <Link href="/llms.txt">llms.txt</Link>
                  <span aria-hidden="true"> | </span>
                  <a href="/openapi.json">OpenAPI spec</a>
                  <span aria-hidden="true"> | </span>
                  <Link href={`${apiBase}/v1/models`}>Catalogue JSON</Link>
                </p>
              </article>
            </div>
            <div className={cardStyles.imageCell}>
              <div className={codeStyles.cell}>
                <CodeTabs />
              </div>
            </div>
          </Appear>
        </ul>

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
