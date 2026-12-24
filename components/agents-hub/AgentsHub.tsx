/**
 * The /agents hub: one page for agents, two paths. "Use CUSP from your agent" (the buyer side: one line to hand the
 * agent, then the MCP server per tool, the tools it gets and pay per request with no key) and "Run a node with your
 * agent" (the provider side, which /app/provider and provider.md carry in full).
 */
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { CopyLine } from "./CopyLine";
import { agentFiles, mcpUrl, needsLabel, runLine, runSamples, tools, useLine, useSamples, x402Sample } from "./hub";
import styles from "./AgentsHub.module.css";

function PathCard({ href, index, title, body, cta }: { href: string; index: string; title: string; body: string; cta: string }) {
  return (
    <a href={href} className={styles.path}>
      <span className={styles.pathIndex}>{index}</span>
      <span className={styles.pathTitle}>{title}</span>
      <span className={styles.pathBody}>{body}</span>
      <span className={styles.pathCta}>
        {cta}
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 3v9.5M4 8.5l4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </span>
    </a>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className={styles.step}>
      <span className={styles.stepNum} aria-hidden="true">
        {String(n).padStart(2, "0")}
      </span>
      <div className={styles.stepBody}>
        <h3 className={styles.stepTitle}>{title}</h3>
        {children}
      </div>
    </li>
  );
}

export function AgentsHub() {
  return (
    <div className={styles.hub}>
      <nav className={styles.paths} aria-label="Choose a path">
        <PathCard
          href="#use"
          index="Path 1"
          title="Use CUSP from your agent"
          body="Your agent finds a model, pays per request and checks the signed receipt on every answer."
          cta="Connect an agent"
        />
        <PathCard
          href="#run"
          index="Path 2"
          title="Run a node with your agent"
          body="Your agent checks the machine, installs cusp-node, picks a model that fits and starts serving."
          cta="Set up a node"
        />
      </nav>

      <section id="use" className={styles.section} aria-labelledby="use-title">
        <header className={styles.sectionHead}>
          <p className={styles.kicker}>Path 1</p>
          <h2 id="use-title" className={styles.sectionTitle}>
            Use CUSP from your agent
          </h2>
          <p className={styles.sectionLede}>
            One MCP server at <code>{mcpUrl}</code>, nothing to install. It lists live models and prices, runs chat completions, checks each receipt and keeps to the spend cap you set.
          </p>
        </header>

        <ol className={styles.steps}>
          <Step n={1} title="Hand your agent one line">
            <p className={styles.stepText}>Any agent that can read a URL sets itself up from this: it connects the MCP server, asks you for a key and keeps to the cap.</p>
            <CopyLine label="prompt" line={useLine} />
          </Step>
          <Step n={2} title="Or connect it yourself">
            <p className={styles.stepText}>
              One command per tool. Get a key at <Link href="/app/keys">/app/keys</Link> (sign in with a Solana wallet; daily credits are free) and export it as <code>CUSP_API_KEY</code>.
            </p>
            <CodeWindow samples={useSamples} title="Connect CUSP" lineNumbers={false} />
          </Step>
          <Step n={3} title="Ask for something">
            <p className={styles.stepText}>
              Try <q>List the live CUSP models, ask the cheapest one to say hello in five words, and show me the receipt.</q> It works when the agent reports the provider, the tier <b>signed</b>, the cost and a receipt check that passed.
            </p>
          </Step>
        </ol>

        <div className={styles.split}>
          <div className={styles.block}>
            <h3 className={styles.blockTitle}>What the agent gets</h3>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Tool</th>
                    <th scope="col">Does</th>
                    <th scope="col">Needs</th>
                  </tr>
                </thead>
                <tbody>
                  {tools.map((t) => (
                    <tr key={t.name}>
                      <td className={styles.mono}>{t.name}</td>
                      <td>{t.does}</td>
                      <td className={styles.needs} data-needs={t.needs}>
                        {needsLabel[t.needs]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className={styles.block}>
            <h3 className={styles.blockTitle}>Pay per request, no key</h3>
            <p className={styles.stepText}>
              A request with no key gets a <code>402</code> naming its price. The reference agent pays it from its own wallet with one USDC transfer, never above <code>--max-usdc</code>, and checks the receipt that comes back.
            </p>
            <CodeWindow samples={[x402Sample]} lineNumbers={false} />
            <ul className={styles.facts}>
              <li>
                <b>Limits first.</b> Every surface caps <code>max_tokens</code> per request and total spend before anything is sent.
              </li>
              <li>
                <b>Receipts.</b> <code>signed</code> means the provider claimed this model for this exact request and answer. It does not prove the model ran.
              </li>
              <li>
                <b>Fallbacks.</b> If a model has no live provider the closest live one answers, and the response says so.
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section id="run" className={styles.section} aria-labelledby="run-title">
        <header className={styles.sectionHead}>
          <p className={styles.kicker}>Path 2</p>
          <h2 id="run-title" className={styles.sectionTitle}>
            Run a node with your agent
          </h2>
          <p className={styles.sectionLede}>Your agent reads the provider guide, checks the hardware, installs cusp-node, picks a model that fits and starts serving. It asks before anything that spends or installs.</p>
        </header>
        <ol className={styles.steps}>
          <Step n={1} title="Hand your agent one line">
            <CopyLine label="prompt" line={runLine} />
          </Step>
          <Step n={2} title="Or start it from your tool">
            <CodeWindow samples={runSamples} title="Start the setup" lineNumbers={false} />
          </Step>
        </ol>
        <div className={styles.actions}>
          <Button href="/app/provider" arrow>
            Open the provider page
          </Button>
          <Button href="/provider.md" variant="secondary">
            Read provider.md
          </Button>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="files-title">
        <header className={styles.sectionHead}>
          <h2 id="files-title" className={styles.sectionTitle}>
            Written for agents
          </h2>
          <p className={styles.sectionLede}>Plain files an agent can fetch and follow. They stay in step with the API.</p>
        </header>
        <ul className={styles.files}>
          {agentFiles.map((f) => (
            <li key={f.href}>
              <a href={f.href} className={styles.file}>
                <span className={styles.fileName}>{f.label}</span>
                <span className={styles.fileDoes}>{f.does}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
