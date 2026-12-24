"use client";

/**
 * Connect an agent, in three steps: install, add CUSP to the agent, try it. A tool switch picks the agent (Claude
 * Code, any MCP client, Agent Kit, plain Python); chips set the limits the agent's CUSP client enforces and carry the
 * agent's key (masked, with reveal), so every snippet is ready to paste. A last line says what success looks like.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { BUILD_API_URL, REPO_URL } from "@/lib/cusp/config";
import { useAction, useApi } from "../api";
import { MiniButton, cx, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { CodePanel, maskSecret, type PanelKind } from "./CodePanel";
import styles from "./ConnectAgent.module.css";

export type AgentClient = "claude" | "mcp" | "kit" | "python";

const KEY_PLACEHOLDER = "cusp_sk_...";
const SERVER = "$PWD/cusp-market/agents/src/mcp/server.ts";

const CLIENTS: { value: AgentClient; label: string; icon: ReactNode }[] = [
  {
    value: "claude",
    label: "Claude Code",
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" stroke="currentColor" strokeWidth="1.3" />
        <path d="M4.5 6.5 6.5 8l-2 1.5M8 10h3.5" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    ),
  },
  {
    value: "mcp",
    label: "MCP",
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M5.5 1.5v3M10.5 1.5v3M3.5 4.5h9v3a4.5 4.5 0 0 1-9 0zM8 12v2.5" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    ),
  },
  {
    value: "kit",
    label: "Agent Kit",
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 1.5 14 4.75v6.5L8 14.5 2 11.25v-6.5zM2 4.75 8 8l6-3.25M8 8v6.5" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    ),
  },
  {
    value: "python",
    label: "Python",
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M5.5 3.5 2 8l3.5 4.5M10.5 3.5 14 8l-3.5 4.5" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    ),
  },
];

interface Step {
  title: string;
  body: string;
  panel: { kind: PanelKind; label: string; lang: string; code: string; wrap?: boolean };
}

function steps(client: AgentClient, o: { secret: string; base: string; customGateway: boolean; maxTokens: number | null; budgetMicro: number | null; model: string }): { steps: Step[]; verify: ReactNode } {
  const env: [string, string][] = [["CUSP_API_KEY", o.secret]];
  if (o.customGateway) env.push(["CUSP_API_URL", o.base]);
  if (o.maxTokens) env.push(["CUSP_MAX_TOKENS", String(o.maxTokens)]);
  if (o.budgetMicro) env.push(["CUSP_BUDGET_MICRO", String(o.budgetMicro)]);
  const install: Step = {
    title: "Install",
    body: "Get the CUSP agent tools from the repository and install their dependencies.",
    panel: { kind: "terminal", label: "terminal", lang: "sh", code: `git clone ${REPO_URL}\n(cd cusp-market/agents && npm ci)` },
  };
  const prompt = `Use the cusp tools: list the live models, then ask ${o.model} to "say hello in five words" and show me the receipt.`;
  const tryPrompt = (where: string): Step => ({
    title: "Try it",
    body: `Paste this into ${where}.`,
    panel: { kind: "prompt", label: "prompt", lang: "text", code: prompt, wrap: true },
  });
  const agentVerify = (
    <>
      It works when the agent answers and reports the receipt: the provider, the tier <b>Signed</b>, the cost in USDC and a passed receipt check. The call also shows in{" "}
      <Link className={ui.linkish} href="/app/activity">Activity</Link>.
    </>
  );
  switch (client) {
    case "claude":
      return {
        steps: [
          install,
          {
            title: "Add to Claude Code",
            body: "Registers CUSP as an MCP server with your key and limits.",
            panel: { kind: "terminal", label: "terminal", lang: "sh", code: [`claude mcp add cusp \\`, ...env.map(([k, v]) => `  --env ${k}=${v} \\`), `  -- npx tsx ${SERVER}`].join("\n") },
          },
          tryPrompt("Claude Code"),
        ],
        verify: agentVerify,
      };
    case "mcp":
      return {
        steps: [
          install,
          {
            title: "Add to your MCP client",
            body: "Cursor, Claude Desktop or any MCP client: add this server to its config file. Use the full path to the repository.",
            panel: {
              kind: "file",
              label: "mcp.json",
              lang: "json",
              code: JSON.stringify({ mcpServers: { cusp: { command: "npx", args: ["tsx", SERVER.replace("$PWD", "/path/to")], env: Object.fromEntries(env) } } }, null, 2),
            },
          },
          tryPrompt("your agent's chat"),
        ],
        verify: agentVerify,
      };
    case "kit":
      return {
        steps: [
          { ...install, body: "Get the CUSP plugin and add it, with Solana Agent Kit, to your project.", panel: { ...install.panel, code: `${install.panel.code}\nnpm install solana-agent-kit ./cusp-market/agents` } },
          {
            title: "Add the plugin",
            body: "The plugin enforces your limits before every request and checks every receipt.",
            panel: {
              kind: "file",
              label: "agent.ts",
              lang: "ts",
              code: [
                `import { KeypairWallet, SolanaAgentKit } from "solana-agent-kit";`,
                `import { createCuspPlugin } from "@cusp/agents/agent-kit";`,
                ``,
                `const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {}).use(`,
                `  createCuspPlugin({ apiKey: "${o.secret}",${o.customGateway ? ` baseUrl: "${o.base}",` : ""}${o.maxTokens ? ` maxTokensPerRequest: ${o.maxTokens},` : ""}${o.budgetMicro ? ` budgetMicro: ${o.budgetMicro}n,` : ""} }),`,
                `);`,
                ``,
                `const r = await agent.methods.cuspChat(agent, {`,
                `  model: "${o.model}",`,
                `  messages: [{ role: "user", content: "Say hello in five words." }],`,
                `});`,
                `console.log(r.text, r.tier, r.costMicro, r.receiptOk);`,
              ].join("\n"),
            },
          },
          { title: "Try it", body: "Run the file.", panel: { kind: "terminal", label: "terminal", lang: "sh", code: "npx tsx agent.ts" } },
        ],
        verify: (
          <>
            It works when it prints the answer, <b>signed</b>, the cost in micro-USDC and <b>true</b> for the receipt check. The call also shows in <Link className={ui.linkish} href="/app/activity">Activity</Link>.
          </>
        ),
      };
    case "python":
      return {
        steps: [
          { title: "Install", body: "Any client for the standard chat-completions API works; this one is the most common.", panel: { kind: "terminal", label: "terminal", lang: "sh", code: "pip install openai" } },
          {
            title: "Point it at CUSP",
            body: "Drop-in: only the base URL and the key change.",
            panel: {
              kind: "file",
              label: "main.py",
              lang: "py",
              code: [
                `from openai import OpenAI`,
                ``,
                `client = OpenAI(base_url="${o.base}/v1", api_key="${o.secret}")`,
                `r = client.chat.completions.create(`,
                `    model="${o.model}",`,
                `    messages=[{"role": "user", "content": "Say hello in five words."}],`,
                `    max_tokens=${o.maxTokens ?? 512},`,
                `)`,
                `print(r.choices[0].message.content)`,
              ].join("\n"),
            },
          },
          { title: "Try it", body: "Run the script.", panel: { kind: "terminal", label: "terminal", lang: "sh", code: "python main.py" } },
        ],
        verify: (
          <>
            It works when it prints a short greeting. The request and its signed receipt show in <Link className={ui.linkish} href="/app/activity">Activity</Link>. A plain client has no budget of its own: it stops when your credits run out.
          </>
        ),
      };
  }
}

function Chip({ label, children, invalid }: { label: string; children: ReactNode; invalid?: boolean }) {
  return (
    <label className={cx(styles.chip, invalid && styles.chipInvalid)}>
      <span className={styles.chipLabel}>{label}</span>
      {children}
    </label>
  );
}

export function ConnectAgent({ model, agentKey, onKey }: { model: string; agentKey: ApiNewKey | null; onKey: (k: ApiNewKey) => void }) {
  const { api, session, signIn, signingIn, bump } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  const { run, pending } = useAction();
  const [client, setClient] = useState<AgentClient>("claude");
  const [maxTokens, setMaxTokens] = useState("512");
  const [budget, setBudget] = useState("1");
  const [reveal, setReveal] = useState(false);

  const base = api.baseUrl ?? BUILD_API_URL;
  const tokensN = Number.parseInt(maxTokens, 10);
  const budgetN = Number.parseFloat(budget);
  const tokensOk = /^\d+$/.test(maxTokens) && tokensN >= 1 && tokensN <= 32_768;
  const budgetOk = Number.isFinite(budgetN) && budgetN > 0 && budgetN <= 10_000;
  const secret = agentKey?.key ?? KEY_PLACEHOLDER;
  const live = api.source === "live";
  const hasLimits = client !== "python";

  const view = useMemo(
    () => steps(client, { secret, base, customGateway: base !== BUILD_API_URL, maxTokens: tokensOk ? tokensN : null, budgetMicro: hasLimits && budgetOk ? Math.round(budgetN * 1_000_000) : null, model }),
    [client, secret, base, tokensOk, tokensN, hasLimits, budgetOk, budgetN, model],
  );

  async function createKey() {
    const name = { claude: "claude-code-agent", mcp: "mcp-agent", kit: "agent-kit", python: "python-agent" }[client];
    const k = await run("connect-key", () => api.createKey(session!.token, name), "Key created and filled in. Copy it now: it is not shown again after you leave.");
    if (k) {
      onKey(k);
      setReveal(false);
      bump();
    }
  }

  return (
    <div className={styles.connect}>
      <div className={styles.tools} role="tablist" aria-label="Agent">
        {CLIENTS.map((c) => (
          <button key={c.value} type="button" role="tab" aria-selected={client === c.value} className={styles.tool} onClick={() => setClient(c.value)}>
            {c.icon}
            {c.label}
          </button>
        ))}
      </div>

      <div className={styles.chips}>
        <Chip label="max tokens" invalid={!tokensOk}>
          <input className={styles.chipInput} inputMode="numeric" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} aria-invalid={!tokensOk} size={5} title="The longest answer per request, 1 to 32768 tokens" />
        </Chip>
        {hasLimits ? (
          <Chip label="budget" invalid={!budgetOk}>
            <input className={styles.chipInput} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} aria-invalid={!budgetOk} size={4} title="The agent stops spending past this, across all its requests" />
            <span className={styles.chipUnit}>USDC</span>
          </Chip>
        ) : null}
        <span className={cx(styles.chip, styles.keyChip)}>
          <span className={styles.chipLabel}>key</span>
          {agentKey ? (
            <>
              <code className={styles.chipKey}>{reveal ? agentKey.key : maskSecret(agentKey.key)}</code>
              <button type="button" className={styles.chipButton} onClick={() => setReveal((r) => !r)} aria-pressed={reveal}>
                {reveal ? "Hide" : "Reveal"}
              </button>
            </>
          ) : !live ? (
            <span className={styles.chipNote}>connect a gateway to create one</span>
          ) : session ? (
            <MiniButton solid busy={pending === "connect-key"} onClick={() => void createKey()}>
              Create a key
            </MiniButton>
          ) : publicKey ? (
            <MiniButton solid busy={signingIn} onClick={() => void signIn()}>
              Sign in to create a key
            </MiniButton>
          ) : (
            <MiniButton solid onClick={modal.open}>
              Sign in to create a key
            </MiniButton>
          )}
        </span>
      </div>

      <ol className={styles.steps}>
        {view.steps.map((s, i) => (
          <li key={`${client}-${i}`} className={styles.step}>
            <span className={styles.stepNum} aria-hidden="true">
              {i + 1}
            </span>
            <div className={styles.stepBody}>
              <h3 className={styles.stepTitle}>{s.title}</h3>
              <p className={styles.stepText}>{s.body}</p>
              <CodePanel {...s.panel} secret={agentKey?.key} reveal={reveal} />
            </div>
          </li>
        ))}
      </ol>

      <p className={styles.verify}>
        <span className={styles.verifyLabel}>Verify it works</span>
        <span>{view.verify}</span>
      </p>
    </div>
  );
}
