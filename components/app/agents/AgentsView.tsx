"use client";

/**
 * Agents: connect an agent to CUSP in three steps (Claude Code, any MCP client, Solana Agent Kit, or plain Python),
 * with its own key and the limits its CUSP client enforces, then see the tools it gets and when each agent key was used.
 */
import { useState } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { relTime } from "@/lib/cusp/format";
import { pickLiveModel } from "@/lib/cusp/live-model";
import { useApi, useNow, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { Empty, ErrorNote, KV, MiniLink, PageHeader, Panel, Skeleton, SourceTag, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import { ConnectAgent } from "./ConnectAgent";

const TOOLS: [string, string, string][] = [
  ["cusp_models", "Live models with the cheapest price, endpoint count and tiers", "no"],
  ["cusp_endpoints", "Every provider endpoint for a model: price, tier, score, speed", "no"],
  ["cusp_chat", "One chat completion, its receipt checked against what was sent and received", "credits"],
  ["cusp_receipt", "A past request's receipt, countersignature, anchor and audit", "no"],
  ["cusp_account", "Credits available, held and spent", "no"],
];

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
        description="Give an agent the CUSP API: it finds models and providers, pays from your credits, and checks the receipt on every answer. Each agent gets its own key and its own spending limits."
        actions={<MiniLink href="/llms.txt">llms.txt</MiniLink>}
      />

      <section className={pages.section}>
        <Panel title="Connect an agent" subtitle="Three steps. Your key and limits are filled into every snippet as you set them.">
          <ConnectAgent model={liveModel} agentKey={key} onKey={setKey} />
        </Panel>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Tools the agent gets" subtitle="Through the MCP server. Agent Kit exposes the same as CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT and CUSP_GET_RECEIPT." flush>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th>Does</th>
                    <th>Spends</th>
                  </tr>
                </thead>
                <tbody>
                  {TOOLS.map(([name, does, spends]) => (
                    <tr key={name}>
                      <td className={ui.mono}>{name}</td>
                      <td className={ui.muted} style={{ whiteSpace: "normal" }}>{does}</td>
                      <td>{spends}</td>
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
