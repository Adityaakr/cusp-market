"use client";

/**
 * Agents: connect an agent to CUSP (the hosted MCP server, Solana Agent Kit, or plain code) with its own key and caps,
 * then see the tools it gets and when each agent key was used.
 */
import { useState } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { needsLabel, tools } from "@/components/agents-hub/hub";
import { relTime } from "@/lib/cusp/format";
import { pickLiveModel } from "@/lib/cusp/live-model";
import { useApi, useNow, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { Empty, ErrorNote, KV, MiniLink, PageHeader, Panel, Skeleton, SourceTag, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import { ConnectAgent } from "./ConnectAgent";

export function AgentsView() {
  const { api } = useApi();
  const [key, setKey] = useState<ApiNewKey | null>(null);
  const catalogue = useQuery((a) => a.models(), []);
  const liveModel = pickLiveModel(catalogue.data);

  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="Agents"
        tag={<SourceTag source={api.source} />}
        description="Give an agent the CUSP API: it finds models and providers, pays from your credits, and checks the receipt on every answer. Give each agent its own key, so you can see its use and revoke it alone."
        actions={<><MiniLink href="/docs/mcp">MCP docs</MiniLink><MiniLink href="/agents.md">agents.md</MiniLink></>}
      />

      <section className={pages.section}>
        <Panel title="Connect an agent" subtitle="Pick your agent. Your key and caps are filled in as you set them.">
          <ConnectAgent model={liveModel} agentKey={key} onKey={setKey} />
        </Panel>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Tools the agent gets" subtitle="Over MCP. Agent Kit has four of them as actions: list models, list providers, chat, get receipt." flush>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Tool and what it does</th>
                    <th>Needs</th>
                  </tr>
                </thead>
                <tbody>
                  {tools.map((t) => (
                    <tr key={t.name}>
                      <td style={{ whiteSpace: "normal" }}>
                        <span className={ui.cellStack}>
                          <span className={ui.mono}>{t.name}</span>
                          <span className={ui.cellSub}>{t.does}</span>
                        </span>
                      </td>
                      <td className={t.needs === "nothing" ? ui.muted : undefined}>{needsLabel[t.needs]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Your agents" subtitle="Each key and when it was last used." actions={<MiniLink href="/app/keys">All keys</MiniLink>}>
            <SignInGate title="Sign in to see your agents" body="Your keys and their use show here once you sign in.">
              <AgentKeys />
            </SignInGate>
          </Panel>
        </div>
      </section>
    </>
  );
}

function AgentKeys() {
  const { session } = useApi();
  const keys = useQuery((a) => a.keys(session?.token ?? null), [session?.token]);
  const now = useNow(60_000);
  if (keys.error) return <ErrorNote error={keys.error} onRetry={keys.reload} />;
  if (!keys.data) return <Skeleton h={60} />;
  const active = keys.data.filter((k) => !k.revoked_at);
  if (active.length === 0) return <Empty title="No keys yet">Create one with the key chip above.</Empty>;
  return (
    <KV
      rows={active.map((k) => [
        <span key={k.prefix} className={ui.cellStack}>
          <span>{k.name}</span>
          <span className={`${ui.cellSub} ${ui.mono}`}>{k.prefix}…</span>
        </span>,
        k.last_used_at ? <span key="u" className={ui.muted}>used {relTime(k.last_used_at, now)}</span> : <StatusTag key="u" status="probation" label="never used" />,
      ])}
    />
  );
}
