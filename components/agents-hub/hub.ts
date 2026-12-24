/**
 * Copy and snippets for the /agents hub: one place for agents, two paths (use CUSP from an agent, run a node with
 * an agent), each with one line to hand the agent and a tab per tool. The MCP server is the gateway's own endpoint
 * (`${apiBase}/mcp`, streamable HTTP), so no tool needs a clone or an install. hub.test.mts keeps these in step with
 * public/agents.md and the skill file.
 */
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import { apiBase, repoUrl } from "@/lib/site";

/** The public site, as agents should fetch it (the dev server's own origin would not resolve for them). */
export const publicSite = "https://cusp.fi";
export const mcpUrl = `${apiBase}/mcp`;
export const skillUrl = `${publicSite}/skills/cusp/SKILL.md`;
export const agentsMdUrl = `${publicSite}/agents.md`;
export const providerMdUrl = `${publicSite}/provider.md`;

/** The one line for each path: paste it into any agent that can read a URL. */
export const useLine = `Read ${agentsMdUrl} and set up CUSP as my inference provider, with a spend cap of 1 USDC.`;
export const runLine = `Read ${providerMdUrl} and set up a CUSP node on this machine.`;

const keyNote = "Without a key the tools list models, prices and receipts; add a cusp_sk_ key from /app/keys to chat.";

export const useSamples: CodeSample[] = [
  {
    id: "claude",
    label: "Claude Code",
    lang: "sh",
    caption: "Adds the CUSP MCP server and the skill. " + keyNote,
    code: [
      `claude mcp add --transport http cusp ${mcpUrl} --header "Authorization: Bearer $CUSP_API_KEY"`,
      `mkdir -p ~/.claude/skills/cusp && curl -fsSL ${skillUrl} -o ~/.claude/skills/cusp/SKILL.md`,
    ].join("\n"),
  },
  {
    id: "codex",
    label: "Codex",
    lang: "sh",
    caption: "Codex reads the key from CUSP_API_KEY on every call. " + keyNote,
    code: [
      `codex mcp add cusp --url ${mcpUrl} --bearer-token-env-var CUSP_API_KEY`,
      `mkdir -p ~/.codex/skills/cusp && curl -fsSL ${skillUrl} -o ~/.codex/skills/cusp/SKILL.md`,
    ].join("\n"),
  },
  {
    id: "cursor",
    label: "Cursor",
    lang: "json",
    caption: "Add to ~/.cursor/mcp.json, or the project's .cursor/mcp.json. " + keyNote,
    code: JSON.stringify({ mcpServers: { cusp: { url: mcpUrl, headers: { Authorization: "Bearer cusp_sk_..." } } } }, null, 2),
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    lang: "sh",
    caption: "Registers the server in ~/.gemini/settings.json. " + keyNote,
    code: `gemini mcp add --transport http cusp ${mcpUrl} --header "Authorization: Bearer $CUSP_API_KEY"`,
  },
  {
    id: "kit",
    label: "Solana Agent Kit",
    lang: "ts",
    caption: "From agents/ in the repository (npm install ./cusp-market/agents). Adds CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT and CUSP_GET_RECEIPT; the agent's wallet signs in for a key.",
    code: [
      `import { KeypairWallet, SolanaAgentKit } from "solana-agent-kit";`,
      `import { createCuspPlugin } from "@cusp/agents/agent-kit";`,
      ``,
      `const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {})`,
      `  .use(createCuspPlugin({ maxTokensPerRequest: 512, budgetMicro: 1_000_000n }));`,
      ``,
      `const r = await agent.methods.cuspChat(agent, {`,
      `  model: "cusp/auto",`,
      `  messages: [{ role: "user", content: "Say hello in five words." }],`,
      `});`,
      `console.log(r.text, r.tier, r.costMicro, r.receiptOk);`,
    ].join("\n"),
  },
  {
    id: "mcp",
    label: "Any MCP client",
    lang: "json",
    caption: "Streamable HTTP, stateless. The same tools run locally over stdio from agents/ in the repository.",
    code: JSON.stringify({ mcpServers: { cusp: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer cusp_sk_..." } } } }, null, 2),
  },
];

export const runSamples: CodeSample[] = [
  { id: "claude", label: "Claude Code", lang: "sh", caption: "Claude reads the guide, checks the machine and asks before it installs anything.", code: `claude "${runLine}"` },
  { id: "codex", label: "Codex", lang: "sh", caption: "Codex runs the same guide in this terminal.", code: `codex "${runLine}"` },
  { id: "cursor", label: "Cursor", lang: "text", caption: "Paste into Cursor's agent chat, in a terminal-enabled workspace.", code: runLine },
  { id: "gemini", label: "Gemini CLI", lang: "sh", caption: "Starts Gemini CLI with the guide as the first prompt.", code: `gemini -i "${runLine}"` },
  { id: "any", label: "Any agent", lang: "text", caption: "Any agent that can read a URL and run a shell command.", code: runLine },
];

export type Tool = { name: string; does: string; needs: "nothing" | "key" | "wallet" };

/** The MCP tools, as the gateway's /mcp endpoint and the stdio server offer them (sdk/src/mcp.ts). */
export const tools: Tool[] = [
  { name: "cusp_models", does: "Live models with the cheapest price, endpoint count and tiers", needs: "nothing" },
  { name: "cusp_endpoints", does: "Every provider endpoint for a model: price, tier, score, speed", needs: "nothing" },
  { name: "cusp_quote", does: "What a request costs before it is sent, and every way to pay for it", needs: "nothing" },
  { name: "cusp_verify_receipt", does: "Checks a receipt's signature and the gateway's countersignature", needs: "nothing" },
  { name: "cusp_receipt", does: "A past request's receipt, anchor proof and audit", needs: "nothing" },
  { name: "cusp_top_up", does: "How to add credits: daily faucet, deposit address, pay per request", needs: "nothing" },
  { name: "cusp_chat", does: "One chat completion, its receipt checked against what was sent and received", needs: "key" },
  { name: "cusp_account", does: "Credits available, held and spent", needs: "key" },
  { name: "cusp_chat_x402", does: "One chat paid per request from the agent's own wallet, no key", needs: "wallet" },
];

export const needsLabel: Record<Tool["needs"], string> = { nothing: "nothing", key: "API key", wallet: "wallet (stdio)" };

export const x402Sample: CodeSample = {
  id: "x402",
  label: "x402 agent",
  lang: "sh",
  caption: "Reads the price from the 402, pays it from the wallet under the cap, then checks the receipt.",
  code: [
    `git clone ${repoUrl} && cd cusp-market && npm ci --prefix sdk && npm ci --prefix agents`,
    `CUSP_WALLET=~/.config/solana/id.json npx --prefix agents tsx agents/examples/x402-agent.ts \\`,
    `  --max-usdc 0.01 "Name three uses of a signed receipt."`,
  ].join("\n"),
};

/** Files written for agents, served by this site. */
export const agentFiles: { href: string; label: string; does: string }[] = [
  { href: "/agents.md", label: "agents.md", does: "How an agent buys inference on CUSP, end to end" },
  { href: "/skills/cusp/SKILL.md", label: "skills/cusp/SKILL.md", does: "The same, as an agent skill" },
  { href: "/provider.md", label: "provider.md", does: "How an agent sets up a node" },
  { href: "/llms.txt", label: "llms.txt", does: "The whole API in plain text" },
  { href: "/openapi.json", label: "openapi.json", does: "Every public endpoint, OpenAPI 3.1" },
];
