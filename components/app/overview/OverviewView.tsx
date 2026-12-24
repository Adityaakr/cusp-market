"use client";

/** Developer home: the network at a glance, the three steps to a first call, code to paste, and the models. */
import { pickLiveModel } from "@/lib/cusp/live-model";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { useApi, useQuery } from "../api";
import { CodeTabs } from "../agents/CodeTabs";
import { mcpTabs } from "../agents/mcp-tabs";
import { MiniLink, PageHeader, Panel } from "../ui";
import pages from "../pages.module.css";
import { NetworkRuler } from "./NetworkRuler";
import { LiveBoard } from "../network/LiveBoard";
import { ReceiptPreview } from "./ReceiptPreview";
import { NetworkCards } from "./NetworkCards";
import { Quickstart } from "./Quickstart";

export function OverviewView() {
  const models = useQuery((a) => a.models(), []);
  const liveModel = pickLiveModel(models.data);
  const { api } = useApi();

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
        description="Point the SDK or agent you already use at CUSP. Each request goes to the provider that best fits your price, speed and reputation, and comes back with a receipt signed by the node that answered. Verify it right in your browser."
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
        <NetworkRuler />
      </section>

      <section className={pages.section}>
        <LiveBoard />
        <p style={{ marginTop: 8 }}>
          <MiniLink href="/app/models">All models</MiniLink> <MiniLink href="/app/leaderboard">Provider leaderboard</MiniLink>
        </p>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Quickstart" subtitle="From nothing to a first answer with a receipt, in about a minute.">
            <Quickstart model={liveModel} />
          </Panel>

          <div className={pages.col}>
            <ReceiptPreview />
            <Panel title="For agents" subtitle="The same API as MCP tools. One line, nothing to install." actions={<MiniLink href="/app/agents">Set up an agent</MiniLink>}>
              <CodeTabs label="MCP client" tabs={mcpTabs(`${api.baseUrl ?? BUILD_API_URL}/mcp`).slice(0, 4)} />
              <p style={{ marginTop: 10, fontSize: 13, color: "var(--ink-2)" }}>
                Docs for agents: <a href="/agents.md" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>/agents.md</a>
              </p>
            </Panel>
          </div>
        </div>
      </section>
    </>
  );
}
