/**
 * The For providers half of the /agents hub: one prompt, a tab per tool, then the seven steps the agent takes as one
 * sheet (step, command, how it knows it worked), and the reference tables. Content is hub.ts, which the tests keep in
 * step with public/agents/providers.md.
 */
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { CopyLine } from "./CopyLine";
import { providerErrors, providerPaths, providerRun, providerSamples, providersLine, providerSteps } from "./hub";
import hub from "./AgentsHub.module.css";
import styles from "./ProvidersSection.module.css";

function Pairs({ title, rows }: { title: string; rows: { what: string; code: string }[] }) {
  return (
    <div className={styles.block}>
      <h3 className={hub.blockTitle}>{title}</h3>
      <dl className={styles.pairs}>
        {rows.map((r) => (
          <div key={r.what}>
            <dt>{r.what}</dt>
            <dd>{r.code}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function ProvidersSection() {
  return (
    <section id="providers" className={hub.section} aria-labelledby="providers-title">
      <header className={styles.head}>
        <div className={hub.sectionHead}>
          <p className={hub.kicker}>For providers</p>
          <h2 id="providers-title" className={hub.sectionTitle}>
            Set up a node with your agent
          </h2>
          <p className={hub.sectionLede}>Give it one line. It checks your machine, shows you the plan, and waits for your yes before it installs, downloads or stakes.</p>
        </div>
        <Button href="/providers" variant="secondary" arrow>
          What a node earns
        </Button>
      </header>

      <div className={hub.lead}>
        <CopyLine label="prompt" line={providersLine} />
        <CodeWindow samples={providerSamples} title="Start the setup" lineNumbers={false} />
      </div>

      <div className={styles.block}>
        <h3 className={hub.blockTitle}>What it runs, step by step</h3>
        <ol className={styles.sheet} aria-label="Provider setup steps">
          {providerSteps.map((s, i) => (
            <li key={s.title} className={styles.row}>
              <div className={styles.step}>
                <span className={styles.num} aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h4 className={styles.name}>{s.title}</h4>
                  {s.asks ? <span className={styles.asks}>Asks you first</span> : null}
                </div>
              </div>
              <pre className={styles.command}>
                <code>{s.command}</code>
              </pre>
              <p className={styles.check}>
                <b>Check</b> {s.check}
              </p>
            </li>
          ))}
        </ol>
      </div>

      <div className={styles.two}>
        <Pairs title="Where the model comes from" rows={providerPaths.map((r) => ({ what: r.machine, code: r.flag }))} />
        <Pairs title="Once it is running" rows={providerRun.map((r) => ({ what: r.does, code: r.command }))} />
      </div>

      <div className={styles.block}>
        <h3 className={hub.blockTitle}>If it stops on an error</h3>
        <dl className={`${styles.pairs} ${styles.errors}`}>
          {providerErrors.map((r) => (
            <div key={r.error}>
              <dt className={styles.errorText}>{r.error}</dt>
              <dd className={styles.fix}>{r.fix}</dd>
            </div>
          ))}
        </dl>
        <p className={hub.stepText}>
          The full list, with cloud GPUs and staking, is in <a href="/agents/providers.md">providers.md</a>.
        </p>
      </div>

      <div className={hub.actions}>
        <Button href="/app/provider" arrow>
          Open the provider console
        </Button>
        <Button href="/agents/providers.md" variant="secondary">
          Read providers.md
        </Button>
      </div>
    </section>
  );
}
