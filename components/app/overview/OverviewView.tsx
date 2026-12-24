"use client";

/** Developer home: the network at a glance, the three steps to a first call, code to paste, and the models. */
import { useCopy, useQuery } from "../api";
import { CodeBlock, MiniLink, PageHeader, Panel } from "../ui";
import pages from "../pages.module.css";
import { LastHourRuler } from "../network/LastHourRuler";
import { LiveBoard } from "../network/LiveBoard";
import { ReceiptPreview } from "./ReceiptPreview";
import { NetworkCards } from "./NetworkCards";
import { Quickstart } from "./Quickstart";

export function OverviewView() {
  const models = useQuery((a) => a.models(), []);
  const first = models.data?.find((m) => m.cusp.endpoints > 0) ?? models.data?.[0];
  const copy = useCopy();

  return (
    <>
      <PageHeader
        eyebrow="developer"
        title={
          <>
            {["Every open model.", "One API.", "Proof with every answer."].map((line) => (
              <span key={line} style={{ display: "block" }}>
                {line}
              </span>
            ))}
          </>
        }
        description="Point any OpenAI-compatible SDK or agent at CUSP. Each request goes to the provider that best fits your price, speed and reputation, and comes back with a receipt signed by the node that answered. Verify it right in your browser."
        actions={
          <>
            <MiniLink href="/app/playground" solid>
              Open the playground
            </MiniLink>
            <MiniLink href="/app/models">Browse models</MiniLink>
          </>
        }
      />

      <section className={pages.section}>
        <NetworkCards />
        <LastHourRuler />
      </section>

      <section className={pages.section}>
        <LiveBoard />
        <p style={{ marginTop: 8 }}>
          <MiniLink href="/app/models">All models</MiniLink> <MiniLink href="/app/leaderboard">Provider leaderboard</MiniLink>
        </p>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Quickstart" subtitle="Three steps from nothing to a first answer with a receipt.">
            <Quickstart model={first?.id ?? "qwen/qwen3-8b"} />
          </Panel>

          <div className={pages.col}>
            <ReceiptPreview />
            <Panel title="For agents" subtitle="The same API, as tools: models, endpoints, chat with a checked receipt." actions={<MiniLink href="/app/agents">Set up an agent</MiniLink>}>
              <CodeBlock code={"claude mcp add cusp --env CUSP_API_KEY=cusp_sk_... \\\n  -- npx tsx cusp-market/agents/src/mcp/server.ts"} label="claude code" onCopy={(c) => copy(c, "Copied")} />
              <p style={{ marginTop: 10, fontSize: 13, color: "var(--ink-2)" }}>
                Docs for agents: <a href="/llms.txt" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>/llms.txt</a>
              </p>
            </Panel>
          </div>
        </div>
      </section>
    </>
  );
}
