/**
 * /agents/node: an agent that sets up and runs a provider node. Quickstart, the steps it takes with how it knows each
 * worked, where the model comes from, running it, and the errors. Content is hub.ts, which the tests keep in step
 * with public/agents/providers.md.
 */
import Link from "next/link";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { CopyCode } from "./CopyLine";
import { Errors, Guide, Part, Quickstart, Safety, Steps, Table } from "./Guide";
import { nodeQuickstart, providerErrors, providerPaths, providerRun, providerSamples, providerSteps } from "./hub";

const SECTIONS = [
  { id: "quickstart", label: "Quickstart" },
  { id: "by-hand", label: "By hand" },
  { id: "steps", label: "What it runs" },
  { id: "model", label: "Choose the model" },
  { id: "running", label: "Once it is running" },
  { id: "errors", label: "Errors" },
  { id: "safety", label: "Safety" },
];

export function NodeGuide() {
  return (
    <Guide sections={SECTIONS} other={{ href: "/agents/buy", label: "Buy inference instead" }}>
      <Part
        id="quickstart"
        title="Quickstart"
        lede={
          <>
            Give your agent one line. It checks the machine, shows you the plan and waits for your yes. See <Link href="/providers">what a node earns</Link> first if you like.
          </>
        }
      >
        <CodeWindow fit samples={providerSamples} title="Start the setup" lineNumbers={false} />
      </Part>

      <Part id="by-hand" title="Or in three steps yourself">
        <Quickstart steps={nodeQuickstart.map((s) => ({ title: s.title, body: s.body, code: <CodeWindow fit samples={[s.sample]} title={s.title} lineNumbers={false} /> }))} />
      </Part>

      <Part id="steps" title="What it runs, step by step" lede="Open a step for its command, and how the agent knows it worked.">
        <Steps steps={providerSteps} label="Steps an agent takes to set up a node" />
      </Part>

      <Part id="model" title="Choose the model" lede="Add one of these to the quickstart command.">
        <Table
          label="Where the model comes from"
          head={["You have", "Use"]}
          rows={providerPaths.map((r) => [r.machine, r.flag.startsWith("nothing") ? "Nothing: quickstart finds it first" : <CopyCode key="c" code={r.flag} />])}
        />
      </Part>

      <Part
        id="running"
        title="Once it is running"
        lede={
          <>
            Checks, traffic and earnings are also in the <Link href="/app/provider">provider console</Link>.
          </>
        }
      >
        <Table label="Commands for a running node" head={["To", "Run"]} rows={providerRun.map((r) => [r.does, <CopyCode key="c" code={r.command} />])} />
      </Part>

      <Part
        id="errors"
        title="If it stops on an error"
        lede={
          <>
            The full list, with cloud GPUs and staking, is in <a href="/agents/providers.md">providers.md</a>.
          </>
        }
      >
        <Errors rows={providerErrors} label="Node setup errors" />
      </Part>

      <Safety />
    </Guide>
  );
}
