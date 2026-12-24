"use client";

/**
 * Agents: connect an agent to CUSP (MCP server, Solana Agent Kit, or any chat-completions client), set the limits its
 * CUSP client enforces before each request, give it its own key, and see when each agent key was last used.
 */
import { useMemo, useState, type FormEvent } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { BUILD_API_URL, REPO_URL } from "@/lib/cusp/config";
import { relTime } from "@/lib/cusp/format";
import { pickLiveModel } from "@/lib/cusp/live-model";
import { useAction, useApi, useCopy, useNow, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { ActionButton, CodeBlock, Empty, ErrorNote, Field, Input, KV, MiniButton, MiniLink, PageHeader, Panel, Segmented, Skeleton, SourceTag, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "../account/Account.module.css";

type Client = "claude" | "mcp" | "kit" | "openai";

const TOOLS: [string, string, string][] = [
  ["cusp_models", "Live models with the cheapest price, endpoint count and tiers", "no"],
  ["cusp_endpoints", "Every provider endpoint for a model: price, tier, score, speed", "no"],
  ["cusp_chat", "One chat completion, its receipt checked against what was sent and received", "credits"],
  ["cusp_receipt", "A past request's receipt, countersignature, anchor and audit", "no"],
  ["cusp_account", "Credits available, held and spent", "no"],
];

const KEY_PLACEHOLDER = "cusp_sk_...";

export function AgentsView() {
  const { api } = useApi();
  const [client, setClient] = useState<Client>("claude");
  const [maxTokens, setMaxTokens] = useState("512");
  const [budget, setBudget] = useState("1");
  const [key, setKey] = useState<ApiNewKey | null>(null);
  const copy = useCopy();

  const catalogue = useQuery((a) => a.models(), []);
  const liveModel = pickLiveModel(catalogue.data);
  const base = api.baseUrl ?? BUILD_API_URL;
  const customGateway = base !== BUILD_API_URL;
  const tokensN = Number.parseInt(maxTokens, 10);
  const budgetN = Number.parseFloat(budget);
  const tokensOk = Number.isInteger(tokensN) && tokensN >= 1 && tokensN <= 32_768;
  const budgetOk = Number.isFinite(budgetN) && budgetN > 0 && budgetN <= 10_000;
  const budgetMicro = budgetOk ? Math.round(budgetN * 1_000_000) : null;
  const secret = key?.key ?? KEY_PLACEHOLDER;

  const snippet = useMemo(() => {
    const env: [string, string][] = [["CUSP_API_KEY", secret]];
    if (customGateway) env.push(["CUSP_API_URL", base]);
    if (tokensOk) env.push(["CUSP_MAX_TOKENS", String(tokensN)]);
    if (budgetMicro) env.push(["CUSP_BUDGET_MICRO", String(budgetMicro)]);
    const server = "/path/to/cusp-market/agents/src/mcp/server.ts";
    switch (client) {
      case "claude":
        return {
          label: "terminal",
          code: [
            `git clone ${REPO_URL}`,
            `(cd cusp-market/agents && npm ci)`,
            `claude mcp add cusp \\`,
            ...env.map(([k, v]) => `  --env ${k}=${v} \\`),
            `  -- npx tsx ${server.replace("/path/to/", "$PWD/")}`,
          ].join("\n"),
        };
      case "mcp":
        return {
          label: "mcp config (Cursor, Claude Desktop, any MCP client)",
          code: JSON.stringify({ mcpServers: { cusp: { command: "npx", args: ["tsx", server], env: Object.fromEntries(env) } } }, null, 2),
        };
      case "kit":
        return {
          label: "typescript",
          code: [
            `import { KeypairWallet, SolanaAgentKit, createVercelAITools } from "solana-agent-kit";`,
            `import { createCuspPlugin } from "@cusp/agents/agent-kit";`,
            ``,
            `const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {}).use(`,
            `  createCuspPlugin({${customGateway ? ` baseUrl: "${base}",` : ""}${tokensOk ? ` maxTokensPerRequest: ${tokensN},` : ""}${budgetMicro ? ` budgetMicro: ${budgetMicro},` : ""} }),`,
            `);`,
            ``,
            `const r = await agent.methods.cuspChat(agent, { model: "${liveModel}", messages: [{ role: "user", content: "Hello" }] });`,
            `// r.text, r.provider, r.tier, r.costMicro, r.receiptOk`,
            `const tools = createVercelAITools(agent, agent.actions);`,
          ].join("\n"),
        };
      case "openai":
        return {
          label: "python",
          code: [
            `from openai import OpenAI`,
            ``,
            `client = OpenAI(base_url="${base}/v1", api_key="${secret}")`,
            `r = client.chat.completions.create(`,
            `    model="${liveModel}",`,
            `    messages=[{"role": "user", "content": "Hello"}],`,
            `    max_tokens=${tokensOk ? tokensN : 512},`,
            `)`,
            `print(r.choices[0].message.content)`,
          ].join("\n"),
        };
    }
  }, [client, secret, customGateway, base, tokensOk, tokensN, budgetMicro]);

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
        <div className={pages.twoColWide}>
          <Panel
            title="Connect an agent"
            subtitle="Pick how your agent runs. The snippet fills in your key and limits."
            actions={
              <Segmented
                label="Agent client"
                value={client}
                onChange={setClient}
                options={[
                  { value: "claude", label: "Claude Code" },
                  { value: "mcp", label: "MCP config" },
                  { value: "kit", label: "Agent Kit" },
                  { value: "openai", label: "Python" },
                ]}
              />
            }
          >
            <div className={pages.stack}>
              <CodeBlock code={snippet.code} label={snippet.label} onCopy={(c) => copy(c, "Copied")} />
              {client === "openai" ? (
                <p className={pages.fine}>A plain chat-completions client has no budget of its own: it stops when your credits run out. Use the MCP server or Agent Kit for a spending cap.</p>
              ) : (
                <p className={pages.fine}>
                  The MCP server and the Agent Kit plugin run from the{" "}
                  <a className={ui.linkish} href={REPO_URL} target="_blank" rel="noreferrer">
                    CUSP repository on GitHub
                  </a>{" "}
                  for now; a published package is coming.
                </p>
              )}
              {!key ? <p className={pages.fine}>Replace {KEY_PLACEHOLDER} with a key, or create one for this agent on the right.</p> : null}
            </div>
          </Panel>

          <div className={pages.stack}>
            <Panel title="Spending limits" subtitle="Checked by the agent's CUSP client before each request is sent.">
              <div className={pages.form}>
                <Field label="Longest answer, tokens" htmlFor="agent-max" hint={tokensOk ? "max_tokens on every request" : "A whole number from 1 to 32768"}>
                  <Input id="agent-max" inputMode="numeric" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} aria-invalid={!tokensOk} />
                </Field>
                <Field label="Total budget" htmlFor="agent-budget" hint={budgetOk ? "The agent stops spending past this, across all its requests" : "A positive amount, at most 10000"}>
                  <Input id="agent-budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} suffix="USDC" aria-invalid={!budgetOk} />
                </Field>
              </div>
            </Panel>
            <Panel title="Give it a key">
              <SignInGate title="Sign in to create an agent key" body="Keys belong to your account. Sign in with your wallet to make one for this agent.">
                <AgentKey created={key} onCreated={setKey} />
              </SignInGate>
            </Panel>
          </div>
        </div>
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
                      <td className={ui.muted}>{does}</td>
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

function AgentKey({ created, onCreated }: { created: ApiNewKey | null; onCreated: (k: ApiNewKey | null) => void }) {
  const { api, session, bump } = useApi();
  const { run, pending } = useAction();
  const copy = useCopy();
  const [name, setName] = useState("");
  const sample = api.source === "sample";

  async function create(e: FormEvent) {
    e.preventDefault();
    const k = await run("agent-key", () => api.createKey(session!.token, name.trim() || "agent"), "Key created. It is in the snippet now: copy it before you leave.");
    if (k) {
      onCreated(k);
      setName("");
      bump();
    }
  }

  if (created) {
    return (
      <div className={styles.once} role="status">
        <p>
          <b>{created.name}</b> is in the snippet. Copy it now: CUSP stores only its hash, so it cannot be shown again.
        </p>
        <CodeBlock code={created.key} label="API key" onCopy={(c) => copy(c, "Key copied")} />
        <div>
          <MiniButton onClick={() => onCreated(null)}>Done</MiniButton>
        </div>
      </div>
    );
  }
  return (
    <form className={pages.form} onSubmit={create}>
      <Field label="Agent name" htmlFor="agent-name" hint="The key is named after it, so its use is easy to find.">
        <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="research-agent" maxLength={64} disabled={sample} />
      </Field>
      <div>
        <ActionButton type="submit" busy={pending === "agent-key"} disabled={sample}>
          Create key
        </ActionButton>
      </div>
      {sample ? <p className={pages.fine}>Sample data: connect a gateway in Settings to create real keys.</p> : null}
    </form>
  );
}

function AgentKeys() {
  const { session } = useApi();
  const keys = useQuery((a) => a.keys(session?.token ?? null), [session?.token]);
  const now = useNow(60_000);
  if (keys.error) return <ErrorNote error={keys.error} onRetry={keys.reload} />;
  if (!keys.data) return <Skeleton h={60} />;
  const active = keys.data.filter((k) => !k.revoked_at);
  if (active.length === 0) return <Empty title="No keys yet">Create one for your first agent above.</Empty>;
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
