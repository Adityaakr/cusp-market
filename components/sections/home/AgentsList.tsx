/**
 * Built for agents (anchor #agents): how an AI agent uses CUSP on its own. Each row says whether it works against the
 * public API today ("Available"), is being built ("Building") or is planned ("Planned"), as a word, never a dot.
 */
import { sectionIds } from "@/lib/site";
import { SectionHead } from "./SectionHead";
import shell from "./shell.module.css";
import styles from "./AgentsList.module.css";

const rows: { title: string; body: string; note: string; status: "Available" | "Building" | "Planned" }[] = [
  {
    title: "MCP server",
    body: "Plug CUSP into Claude Code, Cursor or any MCP client and call any open model as a tool, with the receipt returned beside the answer.",
    note: "Five tools, read-only until you give it a key. Runs from the repo.",
    status: "Available",
  },
  {
    title: "Solana Agent Kit plugin",
    body: "Agents on Solana Agent Kit list models and providers, sign in with their own wallet, pay per request from credits and check every receipt.",
    note: "Signing in is a signed message. The plugin sends no transaction.",
    status: "Available",
  },
  {
    title: "Machine-readable everything",
    body: "The model and provider catalogue is JSON, every receipt is signed JSON an agent can check, and llms.txt and an OpenAPI 3.1 spec describe the whole API.",
    note: "GET /v1/models, /v1/providers and /v1/generation are public.",
    status: "Available",
  },
  {
    title: "Pay per request, no account",
    body: "A session key signs cumulative vouchers on a Solana payment channel, only after the receipt checks out. The agent never pays more than it signed.",
    note: "x402 and MPP payments are built and tested, not yet on the public endpoint.",
    status: "Building",
  },
  {
    title: "Routing in plain words",
    body: "Ask for the fastest audited 8B under $0.20 per 1M tokens and CUSP turns it into routing fields you can inspect before the request runs.",
    note: "Until then, set the same rules with the provider object.",
    status: "Planned",
  },
];

export function AgentsList() {
  return (
    <section className={`${shell.section} ${shell.band}`} id={sectionIds.agents} aria-labelledby="agents-title">
      <div className={shell.container}>
        <SectionHead
          id="agents-title"
          split="S06"
          label="Built for agents"
          title="Agents buy inference on their own"
          lede="Every part of CUSP is readable by machines and payable without a person in the loop: the catalogue, the routing rules, the receipt and the payment."
        />
        <ul className={styles.rows}>
          {rows.map((r) => (
            <li key={r.title}>
              <h3>{r.title}</h3>
              <p className={styles.body}>{r.body}</p>
              <p className={styles.note}>{r.note}</p>
              <span className={styles.status} data-status={r.status}>
                {r.status}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
