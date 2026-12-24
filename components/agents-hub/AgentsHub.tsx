/**
 * The /agents hub. Two entry cards, the safety contract every guide holds an agent to, then each section in
 * detail: For providers (run a node; the guide and skill come from the provider lane) and For developers (buy
 * inference: MCP, skill, x402, sessions, credits, receipts), each in its own file. Both have one prompt, a tab per
 * tool, steps that end with their check, and the errors keyed by their exact text. The same content, for agents, is
 * public/agents.md and the two files it links.
 */
import { apiBase } from "@/lib/site";
import { DevelopersSection } from "./DevelopersSection";
import { agentFiles, safety, statusEndpoints } from "./hub";
import { ProvidersSection } from "./ProvidersSection";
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
          md="/agents/providers.md"
          mdLabel="providers.md"
        />
        <EntryCard
          id="developers"
          kicker="For developers"
          title="Let your agent buy inference"
          body="It connects the CUSP MCP server, finds a model and its price, pays per request or from credits under your cap, and checks the signed receipt on every answer."
          md="/agents/developers.md"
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

      <ProvidersSection />

      <DevelopersSection />

      <section className={styles.section} aria-labelledby="machine-title">
        <SectionHead id="machine-title" kicker="For agents" title="Plain files and live status">
          Start at <a href="/agents.md">/agents.md</a>. Every guide is markdown, and every docs page is too: add <code>.md</code> to its address.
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
