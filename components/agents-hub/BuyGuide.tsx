/**
 * /agents/buy: an agent that buys inference. Quickstart, the budget builder, the same key in your code or framework,
 * the steps an agent takes, a real receipt, the ways to pay, the tools and the errors. Content is hub.ts, which the
 * tests keep in step with public/agents/developers.md.
 */
import Link from "next/link";
import { ModelCode } from "@/components/developers/ModelCode";
import { callSamples } from "@/components/developers/samples";
import { Widget } from "@/components/developers/widgets";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { CopyCode, CopyLine } from "./CopyLine";
import { Errors, Guide, More, Part, Quickstart, Safety, Steps, Table } from "./Guide";
import { COMMON_ERRORS, developerErrors, developerSamples, developersLine, developerSteps, firstRequest, frameworkSamples, frameworksUrl, installSamples, needsLabel, payModes, tools, x402Sample } from "./hub";
import { RulesBuilder } from "./RulesBuilder";
import styles from "./Guide.module.css";

const SECTIONS = [
  { id: "quickstart", label: "Quickstart" },
  { id: "budget", label: "Set its budget" },
  { id: "code", label: "In your code" },
  { id: "steps", label: "What it runs" },
  { id: "receipt", label: "Check a receipt" },
  { id: "pay", label: "Ways to pay" },
  { id: "tools", label: "Tools" },
  { id: "errors", label: "Errors" },
  { id: "safety", label: "Safety" },
];

const codeSamples = callSamples.filter((s) => ["ts", "py", "curl"].includes(s.id));

export function BuyGuide() {
  return (
    <Guide sections={SECTIONS} other={{ href: "/agents/node", label: "Run a node instead" }}>
      <Part id="quickstart" title="Quickstart" lede="Paste this line and your agent does the rest, or take the three steps yourself.">
        <CopyLine label="prompt" line={developersLine} />
        <Quickstart
          steps={[
            {
              title: "Install",
              body: (
                <>
                  Make a key with a cap on <Link href="/app/agents">your agents page</Link>, then add the CUSP skill. Credits are free: 5 USDC a day while you hold under 1.
                </>
              ),
              code: <CodeWindow fit samples={installSamples} title="Install" lineNumbers={false} />,
            },
            { title: "Connect", body: "Add the CUSP tools to the agent you use.", code: <CodeWindow fit samples={developerSamples} title="Connect CUSP" lineNumbers={false} /> },
            { title: "First request, within budget", body: "Ask the agent to read what it may spend, price the request, then send it. The answer says what it cost and whether its receipt checks out.", code: <CodeWindow fit samples={[firstRequest]} title="Tool calls" lineNumbers={false} /> },
          ]}
        />
      </Part>

      <Part id="budget" title="Set a budget it cannot pass" lede="CUSP checks these rules on every request, so they hold whatever the agent does. Change them and see what each model would answer.">
        <RulesBuilder />
      </Part>

      <Part
        id="code"
        title="In your code"
        lede={
          <>
            The standard chat-completions format: change the base URL and the key. Full agents with tools and receipt checks are in the <a href={frameworksUrl}>framework examples</a>.
          </>
        }
      >
        <CodeWindow fit samples={frameworkSamples} title="Agent frameworks" />
        <ModelCode fit samples={codeSamples} title="One request" />
      </Part>

      <Part id="steps" title="What it runs, step by step" lede="What your agent does when you paste the line. Open a step for its command and check.">
        <Steps steps={developerSteps} label="Steps an agent takes to buy inference" />
      </Part>

      <Part
        id="receipt"
        title="A receipt it can check"
        lede={
          <>
            A real one, checked in your browser. Change a value to see which signature breaks. The <code>signed</code> tier shows who answered, not that the model ran; <Link href="/docs/receipts">higher tiers</Link> test for that.
          </>
        }
      >
        <Widget name="receipt" />
      </Part>

      <Part id="pay" title="Three ways to pay">
        <ul className={styles.pay}>
          {payModes.map((m) => (
            <li key={m.mode}>
              <h3>{m.mode}</h3>
              <dl>
                <div>
                  <dt>Best for</dt>
                  <dd>{m.best}</dd>
                </div>
                <div>
                  <dt>Needs</dt>
                  <dd>{m.need}</dd>
                </div>
                <div>
                  <dt>Charged</dt>
                  <dd>{m.charged}</dd>
                </div>
                <div>
                  <dt>Limit</dt>
                  <dd>{m.limit}</dd>
                </div>
              </dl>
              <Link href={m.href}>{m.link}</Link>
            </li>
          ))}
        </ul>
        <CodeWindow fit samples={[x402Sample]} title="Pay per request from a wallet" lineNumbers={false} />
      </Part>

      <Part
        id="tools"
        title="The tools"
        lede={
          <>
            What each one needs is under its name. Live models and prices are also on the <Link href="/docs/models">models page</Link>.
          </>
        }
      >
        <Table
          label="CUSP tools"
          head={["Tool", "What it does", "Example"]}
          rows={tools.map((t) => [
            <span key="n" className={styles.code}>
              <code>{t.name}</code>
              {t.needs === "nothing" ? null : <small>needs {needsLabel[t.needs]}</small>}
            </span>,
            t.does,
            <CopyCode key="e" code={t.example} />,
          ])}
        />
      </Part>

      <Part
        id="errors"
        title="If it stops on an error"
        lede={
          <>
            A refused request costs nothing, and names the rule that stopped it. More in the <Link href="/docs/api#error-codes">API reference</Link>.
          </>
        }
      >
        <Errors rows={developerErrors.slice(0, COMMON_ERRORS)} label="Common errors" />
        <More label={`${developerErrors.length - COMMON_ERRORS} more codes`}>
          <Errors rows={developerErrors.slice(COMMON_ERRORS)} label="More errors" />
        </More>
      </Part>

      <Safety />
    </Guide>
  );
}
