/**
 * /agents: a short hub. Two cards, one per audience (buy inference, run a node), each with one thing to copy; three
 * tiles on what an agent on CUSP gets; what is live now; and the files written for tools. The guides are /agents/buy
 * and /agents/node. The cards keep the ids `developers` and `providers`, so old links to those anchors still land.
 */
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { apiBase } from "@/lib/site";
import { CopyLine } from "./CopyLine";
import { agentFiles, buyStarter, providersLine, statusEndpoints } from "./hub";
import { LiveStrip } from "./LiveStrip";
import styles from "./AgentsHub.module.css";

const PROOF = [
  { title: "A budget it cannot pass", body: "Caps per request, per day and in total, checked by CUSP before anything is sent.", href: "/agents/buy#budget", link: "Try the rules" },
  { title: "A receipt it can check", body: "Every answer is signed by the node that served it and countersigned by CUSP.", href: "/agents/buy#receipt", link: "Check a real one" },
  { title: "Pay per request", body: "No account needed: the agent pays each request from its own wallet, under your cap.", href: "/agents/buy#pay", link: "Compare ways to pay" },
];

function Choice({ id, title, lines, label, line, href, cta }: { id: string; title: string; lines: string[]; label: string; line: string; href: string; cta: string }) {
  return (
    <article id={id} className={styles.choice}>
      <h2 className={styles.choiceTitle}>{title}</h2>
      <ul className={styles.choiceLines}>
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <CopyLine label={label} line={line} stacked />
      <div>
        <Button href={href} arrow plain>
          {cta}
        </Button>
      </div>
    </article>
  );
}

export function AgentsHub() {
  return (
    <div className={styles.hub}>
      <div className={styles.choices}>
        <Choice
          id="developers"
          title="Buy inference from your agent"
          lines={["Connect over MCP, or change one base URL.", "Set a budget on the key; CUSP holds the agent to it.", "Every answer comes with a receipt, already checked."]}
          label="Claude Code"
          line={buyStarter}
          href="/agents/buy"
          cta="Buying guide"
        />
        <Choice
          id="providers"
          title="Let your agent run a node"
          lines={["It checks the machine and picks a model that fits.", "It asks before it installs, downloads or stakes.", "It passes the checks, then serves and earns USDC."]}
          label="Paste to your agent"
          line={providersLine}
          href="/agents/node"
          cta="Node guide"
        />
      </div>

      <ul className={styles.proof} aria-label="What an agent gets on CUSP">
        {PROOF.map((p) => (
          <li key={p.title}>
            <h3>{p.title}</h3>
            <p>{p.body}</p>
            <Link href={p.href}>{p.link}</Link>
          </li>
        ))}
      </ul>

      <LiveStrip />

      <section className={styles.tools} aria-labelledby="machine-title">
        <h2 id="machine-title">For tools</h2>
        <div>
          <p>
            {agentFiles.map((f) => (
              <a key={f.href} href={f.href} title={f.does}>
                {f.label}
              </a>
            ))}
          </p>
          <p>
            <span>Status JSON</span>
            {statusEndpoints.map((s) => (
              <a key={s.path} href={`${apiBase}${s.path}`}>
                {s.label}
              </a>
            ))}
          </p>
        </div>
      </section>
    </div>
  );
}
