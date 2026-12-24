"use client";

/**
 * Connect an agent. A tool switch picks the client: the hosted MCP server for Claude Code, Codex, Cursor, Gemini CLI
 * and any MCP client, the Solana Agent Kit plugin, or plain code. Chips pick the model, set the caps and carry the
 * agent's key (masked, with reveal), so every snippet is ready to paste. A key made here carries the budget as its total
 * cap, so the gateway stops it there whatever the agent does; Agent Kit also checks both caps in code. A last line says what success looks like.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useId, useMemo, useState, type ReactNode } from "react";
import { useRememberedTab } from "@/components/developers/tab-memory";
import { ModelPicker } from "@/components/developers/ModelPicker";
import { rememberModel, useModelChoice, type Thinking } from "@/components/developers/model-choice";
import type { ApiModel, ApiNewKey } from "@/lib/cusp/api-types";
import { BUILD_API_URL, REPO_URL } from "@/lib/cusp/config";
import { fromMicroText, NO_RULES, readDraft } from "@/lib/cusp/key-rules";
import { useAction, useApi } from "../api";
import { MiniButton, cx, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { CodePanel, maskSecret, type PanelKind } from "./CodePanel";
import { TabRow } from "./CodeTabs";
import { mcpTabs } from "./mcp-tabs";
import styles from "./ConnectAgent.module.css";

const KEY_PLACEHOLDER = "cusp_sk_...";
const CLIENTS = ["Claude Code", "Codex", "Cursor", "Gemini CLI", "Any MCP client", "Solana Agent Kit", "Python"];
const KEY_NAMES: Record<string, string> = { "Claude Code": "claude-code", Codex: "codex", Cursor: "cursor", "Gemini CLI": "gemini-cli", "Any MCP client": "mcp-agent", "Solana Agent Kit": "agent-kit", Python: "python-agent" };

interface Step {
  title: string;
  body: string;
  panel: { kind: PanelKind; label: string; lang: string; code: string; wrap?: boolean };
}

type Options = { secret: string; base: string; maxTokens: number; budget: number; model: string; thinking: Thinking };

function steps(client: string, o: Options): { steps: Step[]; limits: string; verify: ReactNode } {
  const activity = (
    <Link className={ui.linkish} href="/app/activity">
      Activity
    </Link>
  );
  if (client === "Solana Agent Kit") {
    return {
      steps: [
        { title: "Install", body: "Get the plugin from the repository and add it, with Solana Agent Kit, to your project.", panel: { kind: "terminal", label: "terminal", lang: "sh", code: `git clone ${REPO_URL}\n(cd cusp-market/sdk && npm ci) && (cd cusp-market/agents && npm ci)\nnpm install solana-agent-kit ./cusp-market/agents` } },
        {
          title: "Add the plugin",
          body: "It checks your caps before every request and the receipt after it.",
          panel: {
            kind: "file",
            label: "agent.ts",
            lang: "ts",
            code: [
              `import { KeypairWallet, SolanaAgentKit } from "solana-agent-kit";`,
              `import { createCuspPlugin } from "@cusp/agents/agent-kit";`,
              ``,
              `const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {}).use(`,
              `  createCuspPlugin({`,
              `    apiKey: "${o.secret}",`,
              ...(o.base === BUILD_API_URL ? [] : [`    baseUrl: "${o.base}",`]),
              `    maxTokensPerRequest: ${o.maxTokens},`,
              `    budgetMicro: ${Math.round(o.budget * 1_000_000)}n, // ${o.budget} USDC`,
              `  }),`,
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
      limits: "The plugin also refuses a request that would pass either cap.",
      verify: (
        <>
          It prints the answer, <b>signed</b>, the cost in micro-USDC and <b>true</b> for the receipt check. The call also shows in {activity}.
        </>
      ),
    };
  }
  if (client === "Python") {
    return {
      steps: [
        { title: "Install", body: "Any client for the standard chat-completions API works; this one is the most common.", panel: { kind: "terminal", label: "terminal", lang: "sh", code: `pip install openai\nexport CUSP_API_KEY=${o.secret}` } },
        {
          title: "Point it at CUSP",
          body: "Only the base URL and the key change.",
          panel: {
            kind: "file",
            label: "main.py",
            lang: "py",
            code: [
              `import os`,
              `from openai import OpenAI`,
              ``,
              `cusp = OpenAI(base_url="${o.base}/v1", api_key=os.environ["CUSP_API_KEY"])`,
              `res = cusp.chat.completions.create(`,
              `    model="${o.model}",`,
              `    messages=[{"role": "user", "content": "Say hello in five words."}],`,
              `    max_tokens=${o.maxTokens},`,
              ...(o.thinking === "switch" || o.thinking === "auto" ? [`    extra_body={"reasoning": {"effort": "none"}},`] : []),
              `)`,
              `meta = res.model_extra["cusp"]`,
              `print(res.choices[0].message.content, meta["tier"], meta["costMicro"])`,
            ].join("\n"),
          },
        },
        { title: "Try it", body: "Run the script.", panel: { kind: "terminal", label: "terminal", lang: "sh", code: "python3 main.py" } },
      ],
      limits: "",
      verify: <>It prints a short greeting, <b>signed</b> and the cost in micro-USDC. The request and its receipt show in {activity}.</>,
    };
  }
  const tab = mcpTabs(`${o.base}/mcp`, o.secret).find((t) => t.label === client)!;
  const where: Record<string, string> = {
    "Claude Code": "Registers the hosted CUSP server with your key. Nothing to install.",
    Codex: "Registers the hosted CUSP server. Codex reads the key from CUSP_API_KEY each time it runs.",
    Cursor: "Put this in ~/.cursor/mcp.json, or in the project's .cursor/mcp.json.",
    "Gemini CLI": "Registers the hosted CUSP server with your key. Nothing to install.",
    "Any MCP client": "Add this server to your client's config. It speaks streamable HTTP.",
  };
  return {
    steps: [
      { title: `Add CUSP to ${client === "Any MCP client" ? "your client" : client}`, body: where[client]!, panel: { kind: tab.kind, label: client === "Cursor" || client === "Any MCP client" ? "mcp.json" : "terminal", lang: tab.lang, code: tab.code } },
      {
        title: "Try it",
        body: "Paste this into the agent. It names your caps, so the agent keeps to them.",
        panel: {
          kind: "prompt",
          label: "prompt",
          lang: "text",
          wrap: true,
          code: `Use the cusp tools. Spend at most ${o.budget} USDC in total and ${o.maxTokens} tokens per answer. List the live models, then ask ${o.model} to "say hello in five words" and show me the receipt.`,
        },
      },
    ],
    limits: "The server also stops any answer at 4,096 tokens.",
    verify: (
      <>
        The agent reports the provider, the tier <b>signed</b>, the cost, and a receipt check that passed. The call also shows in {activity}.
      </>
    ),
  };
}

function Chip({ label, children, invalid }: { label: string; children: ReactNode; invalid?: boolean }) {
  return (
    <label className={cx(styles.chip, invalid && styles.chipInvalid)}>
      <span className={styles.chipLabel}>{label}</span>
      {children}
    </label>
  );
}

export function ConnectAgent({ models, agentKey, onKey }: { models: ApiModel[] | null; agentKey: ApiNewKey | null; onKey: (k: ApiNewKey) => void }) {
  const { api, session, signIn, signingIn, bump } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  const { run, pending } = useAction();
  const panelId = useId();
  const at = useRememberedTab(CLIENTS);
  const client = CLIENTS[at]!;
  const [typedTokens, setMaxTokens] = useState<string | null>(null);
  const [typedBudget, setBudget] = useState("1");
  const { id: model, options, thinking } = useModelChoice(models);
  // A model that always thinks first needs room for that before its answer.
  const maxTokens = typedTokens ?? (thinking === "always" || thinking === "auto" ? "2048" : "512");
  // Once a key is made here its own cap is the budget; it changes on the keys page.
  const budget = agentKey?.total_cap_micro ? fromMicroText(agentKey.total_cap_micro) : typedBudget;
  const [reveal, setReveal] = useState(false);

  const base = api.baseUrl ?? BUILD_API_URL;
  const tokensN = Number.parseInt(maxTokens, 10);
  const budgetN = Number(budget);
  const cap = readDraft({ ...NO_RULES, total: budget }).rules.total_cap_micro;
  const tokensOk = /^\d+$/.test(maxTokens) && tokensN >= 1 && tokensN <= 32_768;
  const budgetOk = cap !== null;
  const secret = agentKey?.key ?? KEY_PLACEHOLDER;
  const live = api.source === "live";

  const view = useMemo(
    () => steps(client, { secret, base, maxTokens: tokensOk ? tokensN : 512, budget: budgetOk ? budgetN : 1, model, thinking }),
    [client, secret, base, tokensOk, tokensN, budgetOk, budgetN, model, thinking],
  );

  async function createKey() {
    const k = await run("connect-key", () => api.createKey(session!.token, KEY_NAMES[client] ?? "agent", { total_cap_micro: cap }), "Key created and filled in. Copy it now: it is not shown again after you leave.");
    if (k) {
      onKey(k);
      setReveal(false);
      bump();
    }
  }

  return (
    <div className={styles.connect}>
      <TabRow labels={CLIENTS} label="Agent" panelId={panelId} className={styles.tools} tabClassName={styles.tool} />

      <div className={styles.chips}>
        <ModelPicker models={options.length ? options : null} value={model} onChange={rememberModel} />
        <Chip label="max tokens" invalid={!tokensOk}>
          <input className={styles.chipInput} inputMode="numeric" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} aria-invalid={!tokensOk} size={5} title="The longest answer per request, 1 to 32768 tokens" />
        </Chip>
        <Chip label="budget" invalid={!budgetOk}>
          <input className={styles.chipInput} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} readOnly={!!agentKey?.total_cap_micro} aria-invalid={!budgetOk} size={4} title={agentKey?.total_cap_micro ? "This key's total cap. Change it on the API keys page" : "The most this key may ever spend"} />
          <span className={styles.chipUnit}>USDC</span>
        </Chip>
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
            <MiniButton solid busy={pending === "connect-key"} disabled={!budgetOk} onClick={() => void createKey()}>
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
        <span className={styles.limits}>
          {agentKey?.total_cap_micro ? `CUSP stops this key at ${budget} USDC in total.` : "A key made here stops at this budget."} {view.limits} More rules: <Link className={ui.linkish} href="/app/keys">API keys</Link>.
        </span>
      </div>

      <ol className={styles.steps} id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${at}`}>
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
        <span className={styles.verifyLabel}>It works when</span>
        <span>{view.verify}</span>
      </p>
    </div>
  );
}
