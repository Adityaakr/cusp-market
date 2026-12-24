/**
 * The /cusp-agents hub. Two entry cards, the safety contract every guide holds an agent to, then each section in
 * detail: For providers (run a node; the guide and skill come from the provider lane) and For developers (buy
 * inference: MCP, skill, x402, sessions, credits, receipts). Each section has one prompt, a tab per tool, a runbook
 * where every step ends with its check, and the errors keyed by their exact text. The same content, for agents, is
 * public/cusp-agents.md and the two files it links.
 */
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { apiBase } from "@/lib/site";
import { CopyLine } from "./CopyLine";
import {
  agentFiles,
  developerErrors,
  developerSamples,
  developersLine,
  developerSteps,
  mcpUrl,
  needsLabel,
  payModes,
  providerErrors,
  providerPaths,
  providerRun,
  providerSamples,
  providersLine,
  providerSteps,
  safety,
  statusEndpoints,
  tools,
  x402Sample,
  type AgentStep,
  type ErrorRow,
} from "./hub";
import styles from "./AgentsHub.module.css";

function EntryCard({ id, kicker, title, body, md, mdLabel }: { id: string; kicker: string; title: string; body: string; md: string; mdLabel: string }) {
  return (
    <article className={styles.path}>
      <span className={styles.pathIndex}>{kicker}</span>
      <h2 className={styles.pathTitle}>{title}</h2>
      <p className={styles.pathBody}>{body}</p>
      <div className={styles.pathLinks}>
        <a href={`#${id}`} className={styles.pathCta}>
          See the steps
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 3v9.5M4 8.5l4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </a>
        <a href={md} className={styles.pathMd}>
          {mdLabel}
        </a>
      </div>
    </article>
  );
}

function SectionHead({ id, kicker, title, children }: { id: string; kicker: string; title: string; children: React.ReactNode }) {
  return (
    <header className={styles.sectionHead}>
      <p className={styles.kicker}>{kicker}</p>
      <h2 id={id} className={styles.sectionTitle}>
        {title}
      </h2>
      <p className={styles.sectionLede}>{children}</p>
    </header>
  );
}

function Runbook({ steps, label }: { steps: AgentStep[]; label: string }) {
  return (
    <ol className={styles.runbook} aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.title} className={styles.runStep}>
          <span className={styles.stepNum} aria-hidden="true">
            {String(i + 1).padStart(2, "0")}
          </span>
          <div className={styles.runHead}>
            <h4 className={styles.runTitle}>{s.title}</h4>
            {s.asks && <span className={styles.asks}>asks you first</span>}
          </div>
          <pre className={styles.runCmd}>
            <code>{s.command}</code>
          </pre>
          <p className={styles.runCheck}>
            <b>Check.</b> {s.check}
          </p>
        </li>
      ))}
    </ol>
  );
}

function Errors({ rows, caption }: { rows: ErrorRow[]; caption: string }) {
  return (
    <div className={styles.block}>
      <h3 className={styles.blockTitle}>{caption}</h3>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Error text</th>
              <th scope="col">Do this</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.error}>
                <td className={styles.monoWrap}>{r.error}</td>
                <td>{r.fix}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TwoCol<T>({ title, head, rows, cells }: { title: string; head: [string, string]; rows: T[]; cells: (r: T) => [React.ReactNode, React.ReactNode] }) {
  return (
    <div className={styles.block}>
      <h3 className={styles.blockTitle}>{title}</h3>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{head[0]}</th>
              <th scope="col">{head[1]}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const [a, b] = cells(r);
              return (
                <tr key={i}>
                  <td>{a}</td>
                  <td className={styles.monoWrap}>{b}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AgentsHub() {
  return (
    <div className={styles.hub}>
      <nav className={styles.paths} aria-label="Choose a section">
        <EntryCard
          id="providers"
          kicker="For providers"
          title="Let your agent set up a node"
          body="It checks the machine, installs cusp-node, serves a model you already have or one that fits, and passes admission. It asks before anything installs, downloads or stakes."
          md="/cusp-agents/providers.md"
          mdLabel="providers.md"
        />
        <EntryCard
          id="developers"
          kicker="For developers"
          title="Let your agent buy inference"
          body="It connects the CUSP MCP server, finds a model and its price, pays per request or from credits under your cap, and checks the signed receipt on every answer."
          md="/cusp-agents/developers.md"
          mdLabel="developers.md"
        />
      </nav>

      <section className={styles.contract} aria-labelledby="contract-title">
        <div className={styles.contractHead}>
          <p className={styles.kicker}>Safety contract</p>
          <h2 id="contract-title" className={styles.blockTitle}>
            What every CUSP guide holds your agent to
          </h2>
        </div>
        <ul className={styles.contractList}>
          {safety.map((s) => (
            <li key={s.title}>
              <b>{s.title}</b>
              <span>{s.body}</span>
            </li>
          ))}
        </ul>
      </section>

      <section id="providers" className={styles.section} aria-labelledby="providers-title">
        <SectionHead id="providers-title" kicker="For providers" title="Set up a node with your agent">
          One prompt, and your agent follows the provider guide: every command non-interactive, each with <code>--json</code> and documented exit codes, and safe to run again.
        </SectionHead>

        <div className={styles.lead}>
          <CopyLine label="prompt" line={providersLine} />
          <CodeWindow samples={providerSamples} title="Start the setup" lineNumbers={false} />
        </div>

        <div className={styles.split}>
          <div className={styles.block}>
            <h3 className={styles.blockTitle}>What the agent runs</h3>
            <Runbook steps={providerSteps} label="Provider setup steps" />
          </div>
          <div className={styles.stack}>
            <TwoCol title="Pick the source" head={["Machine", "Flag"]} rows={providerPaths} cells={(r) => [r.machine, r.flag]} />
            <TwoCol title="Earnings, stop and uninstall" head={["Do", "Command"]} rows={providerRun} cells={(r) => [r.does, r.command]} />
            <Errors rows={providerErrors} caption="Errors, by exact text" />
            <p className={styles.stepText}>
              The full table, cloud GPUs and staking are in <a href="/cusp-agents/providers.md">providers.md</a>.
            </p>
          </div>
        </div>

        <div className={styles.actions}>
          <Button href="/app/provider" arrow>
            Open the provider console
          </Button>
          <Button href="/cusp-agents/providers.md" variant="secondary">
            Read providers.md
          </Button>
        </div>
      </section>

      <section id="developers" className={styles.section} aria-labelledby="developers-title">
        <SectionHead id="developers-title" kicker="For developers" title="Buy inference from your agent">
          One MCP server at <code>{mcpUrl}</code>, nothing to install. It lists live models and prices, runs chat completions, checks each receipt and keeps to your cap.
        </SectionHead>

        <div className={styles.lead}>
          <CopyLine label="prompt" line={developersLine} />
          <CodeWindow samples={developerSamples} title="Connect CUSP" lineNumbers={false} />
        </div>

        <div className={styles.split}>
          <div className={styles.block}>
            <h3 className={styles.blockTitle}>What the agent runs</h3>
            <Runbook steps={developerSteps} label="Developer setup steps" />
            <p className={styles.stepText}>
              Keys come from <Link href="/app/keys">/app/keys</Link>: sign in with a Solana wallet; daily credits are free. To test with nothing from you, the agent can sign in with a fresh wallet of its own and claim the daily faucet (developers.md, Sandbox).
            </p>
          </div>
          <div className={styles.stack}>
            <div className={styles.block}>
              <h3 className={styles.blockTitle}>The tools</h3>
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
            <Errors rows={developerErrors} caption="Errors, by code" />
          </div>
        </div>

        <div className={styles.split}>
          <div className={styles.block}>
            <h3 className={styles.blockTitle}>Three ways to pay</h3>
            <ul className={styles.facts}>
              {payModes.map((m) => (
                <li key={m.mode}>
                  <b>{m.mode}.</b> {m.how}
                </li>
              ))}
              <li>
                <b>Receipts.</b> <code>signed</code> means the provider claimed this model for this exact request and answer. It does not prove the model ran.
              </li>
              <li>
                <b>Fallbacks.</b> If a model has no live provider the closest live one answers, and the response says so.
              </li>
            </ul>
          </div>
          <div className={styles.block}>
            <h3 className={styles.blockTitle}>Pay per request, no key</h3>
            <p className={styles.stepText}>
              A request with no key gets a <code>402</code> naming its price. The reference agent pays it with one USDC transfer, never above <code>--max-usdc</code>, and checks the receipt that comes back.
            </p>
            <CodeWindow samples={[x402Sample]} lineNumbers={false} />
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="machine-title">
        <SectionHead id="machine-title" kicker="For agents" title="Plain files and live status">
          Start at <a href="/cusp-agents.md">/cusp-agents.md</a>. Every guide is markdown, and every docs page is too: add <code>.md</code> to its address.
        </SectionHead>
        <div className={styles.split}>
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
          <TwoCol title={`Live status, JSON from ${apiBase.replace(/^https?:\/\//, "")}`} head={["Ask", "GET"]} rows={statusEndpoints} cells={(r) => [r.ask, r.path]} />
        </div>
      </section>
    </div>
  );
}
