"use client";

/**
 * Agents: connect an agent to CUSP (the hosted MCP server, Solana Agent Kit, or plain code) with its own key and caps;
 * run each agent as a wallet with its own budget and rules (AgentWallets: live spend, refusals, approvals, pause, stop,
 * spend log); and see the tools an agent gets.
 */
import { useState } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { needsLabel, tools } from "@/components/agents-hub/hub";
import { useApi, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { MiniLink, PageHeader, Panel, SourceTag, ui } from "../ui";
import pages from "../pages.module.css";
import { AgentWallets } from "./AgentWallets";
import { ConnectAgent } from "./ConnectAgent";

export function AgentsView() {
  const { api } = useApi();
  const [key, setKey] = useState<ApiNewKey | null>(null);
  const catalogue = useQuery((a) => a.models(), []);

  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="Agents"
        tag={<SourceTag source={api.source} />}
        description="Give an agent the CUSP API: it finds models and providers, pays from your credits, and checks the receipt on every answer. Give each agent its own key and budget: CUSP checks its rules before every request, and you can pause, stop or revoke it at once."
        actions={<><MiniLink href="/docs/mcp">MCP docs</MiniLink><MiniLink href="/agents.md">agents.md</MiniLink></>}
      />

      <section className={pages.section}>
        <Panel title="Connect an agent" subtitle="Pick your agent. Your model, key and caps are filled in as you set them.">
          <ConnectAgent models={catalogue.data ?? null} agentKey={key} onKey={setKey} />
        </Panel>
      </section>

      <SignInGate title="Sign in to run your agents" body="Your agents, their budgets and what they spent show here once you sign in with your wallet.">
        <AgentWallets models={catalogue.data ?? null} />
      </SignInGate>

      <section className={pages.section}>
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
      </section>
    </>
  );
}
