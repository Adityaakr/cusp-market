/**
 * The For developers half of the /agents hub: one prompt and a tab per tool for an agent, the same call from your own
 * code, a builder for the spending rules of its key, the live catalogue, the steps an agent takes with how it knows each worked, a real receipt checked in the
 * page, the three ways to pay, and the tool and error tables. Content is hub.ts, which the tests keep in step with
 * public/agents/developers.md; it shares its sheet and pair styles with the providers half.
 */
import Link from "next/link";
import { LiveCatalogue } from "@/components/developers/LiveCatalogue";
import { ModelCode } from "@/components/developers/ModelCode";
import { callSamples } from "@/components/developers/samples";
import { Widget } from "@/components/developers/widgets";
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { CopyLine } from "./CopyLine";
import { developerErrors, developerSamples, developersLine, developerSteps, needsLabel, payModes, tools, x402Sample } from "./hub";
import hub from "./AgentsHub.module.css";
import { RulesBuilder } from "./RulesBuilder";
import sheet from "./ProvidersSection.module.css";
import styles from "./DevelopersSection.module.css";

const codeSamples = callSamples.filter((s) => ["ts", "py", "curl"].includes(s.id));

export function DevelopersSection() {
  return (
    <section id="developers" className={hub.section} aria-labelledby="developers-title">
      <header className={sheet.head}>
        <div className={hub.sectionHead}>
          <p className={hub.kicker}>For developers</p>
          <h2 id="developers-title" className={hub.sectionTitle}>
            Buy inference from your agent
          </h2>
          <p className={hub.sectionLede}>Give it one line. It connects over MCP, prices each request before sending it, keeps to your cap and checks the receipt on every answer.</p>
        </div>
        <Button href="/docs" variant="secondary" arrow>
          Developer docs
        </Button>
      </header>

      <div className={hub.lead}>
        <CopyLine label="prompt" line={developersLine} />
        <CodeWindow samples={developerSamples} title="Connect CUSP" lineNumbers={false} />
      </div>

      <div className={sheet.block}>
        <div className={hub.sectionHead}>
          <h3 className={hub.blockTitle}>Give it a budget it cannot pass</h3>
          <p className={hub.stepText}>Each API key carries its own rules: a spending cap, the models it may use, the most it may pay, and a backup model. CUSP checks them on every request, so they hold whatever the agent does. Set them here and see what they do.</p>
        </div>
        <RulesBuilder />
      </div>

      <div className={sheet.block}>
        <h3 className={hub.blockTitle}>What it runs, step by step</h3>
        <ol className={sheet.sheet} aria-label="Developer setup steps">
          {developerSteps.map((s, i) => (
            <li key={s.title} className={sheet.row}>
              <div className={sheet.step}>
                <span className={sheet.num} aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h4 className={sheet.name}>{s.title}</h4>
                  {s.asks ? <span className={sheet.asks}>Asks you first</span> : null}
                </div>
              </div>
              <pre className={sheet.command}>
                <code>{s.command}</code>
              </pre>
              <p className={sheet.check}>
                <b>Check</b> {s.check}
              </p>
            </li>
          ))}
        </ol>
      </div>

      <div className={styles.pair}>
        <div className={styles.copy}>
          <h3 className={hub.blockTitle}>Or call it from your code</h3>
          <p className={hub.stepText}>The standard chat-completions format, so the client you have works. Change the base URL and the key.</p>
          <p className={hub.stepText}>
            Make a key at <Link href="/app/keys">/app/keys</Link> by signing one message with a Solana wallet. Free credits: 5 USDC a day.
          </p>
          <div className={hub.actions}>
            <Button href="/app/keys" arrow>
              Get a key
            </Button>
            <Button href="/docs/quickstart" variant="secondary">
              Quickstart
            </Button>
          </div>
        </div>
        <ModelCode samples={codeSamples} title="One request" />
      </div>

      <div className={sheet.block}>
        <h3 className={hub.blockTitle}>What is live, and what it costs</h3>
        <LiveCatalogue />
      </div>

      <div className={styles.pair}>
        <div className={styles.copy}>
          <h3 className={hub.blockTitle}>A receipt it can check</h3>
          <p className={hub.stepText}>Every answer is signed by the node that served it and countersigned by CUSP. This is a real one, checked in your browser. Change a value to see which signature breaks.</p>
          <p className={hub.stepText}>
            The <code>signed</code> tier means the provider claimed this model for this exact request and answer, and cannot deny it. It does not show that the model ran: <Link href="/docs/receipts">higher tiers</Link> test for that.
          </p>
        </div>
        <Widget name="receipt" />
      </div>

      <div className={sheet.block}>
        <h3 className={hub.blockTitle}>Three ways to pay</h3>
        <ul className={styles.modes}>
          {payModes.map((m) => (
            <li key={m.mode}>
              <h4>{m.mode}</h4>
              <p>{m.how}</p>
              <Link href={m.href}>{m.link}</Link>
            </li>
          ))}
        </ul>
        <CodeWindow samples={[x402Sample]} title="Pay per request from a wallet" lineNumbers={false} />
      </div>

      <div className={sheet.two}>
        <div className={sheet.block}>
          <h3 className={hub.blockTitle}>The tools</h3>
          <dl className={`${sheet.pairs} ${styles.tools}`}>
            {tools.map((t) => (
              <div key={t.name}>
                <dt>
                  <code>{t.name}</code>
                  {t.needs === "nothing" ? null : <span>needs {needsLabel[t.needs]}</span>}
                </dt>
                <dd>{t.does}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className={sheet.block}>
          <h3 className={hub.blockTitle}>If it stops on an error</h3>
          <dl className={`${sheet.pairs} ${sheet.errors}`}>
            {developerErrors.map((r) => (
              <div key={r.error}>
                <dt className={sheet.errorText}>{r.error}</dt>
                <dd className={sheet.fix}>{r.fix}</dd>
              </div>
            ))}
          </dl>
          <p className={hub.stepText}>
            Every code is in the <Link href="/docs/api#error-codes">API reference</Link>. The agent&apos;s own guide is <a href="/agents/developers.md">developers.md</a>.
          </p>
        </div>
      </div>
    </section>
  );
}
