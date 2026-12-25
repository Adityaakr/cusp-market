/**
 * Copy and snippets for the /agents hub: two sections, For providers (run a node) and For developers (buy
 * inference), each with one prompt to hand an agent, a tab per tool, steps that each end with a check, and the error
 * table keyed by exact text. The machine entry is public/agents.md, which links public/agents/providers.md
 * (written by the provider lane, shared through lib/cusp/agent-setup.ts) and developers.md; agents-hub.test.mts keeps these in step with those files, the skill and the MCP tool list.
 */
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import { agentPrompt, claudeMcp, codexMcp, geminiMcp, mcpJson } from "@/components/developers/samples";
import { AGENT_PROMPT, PROVIDER_GUIDE_URL, PROVIDER_SKILL_URL } from "@/lib/cusp/agent-setup";
import { apiBase, repoUrl } from "@/lib/site";

/** The public site, as agents should fetch it (the dev server's own origin would not resolve for them). */
export const publicSite = "https://cusp.fi";
export const mcpUrl = `${apiBase}/mcp`;
export const skillUrl = `${publicSite}/skills/cusp/SKILL.md`;
export const entryMdUrl = `${publicSite}/agents.md`;
export const developersMdUrl = `${publicSite}/agents/developers.md`;
export const providersMdUrl = PROVIDER_GUIDE_URL;
export const providerSkillUrl = PROVIDER_SKILL_URL;

/** The one prompt for each section: paste it into any agent that can read a URL and run a command. */
export const developersLine = agentPrompt;
export const providersLine = AGENT_PROMPT;

/** What every CUSP guide holds an agent to, on both paths. */
export const safety: { title: string; body: string }[] = [
  { title: "No keys, no seeds", body: "The agent never asks for, reads or prints a private key or seed phrase. Wallets are linked by address; API keys stay in the environment." },
  { title: "You say yes first", body: "Installs, downloads, staking and the first spend wait for you. The agent shows the plan, then acts." },
  { title: "Hard spend caps", body: "A key stops at its own cap per day and in total, on CUSP's side. Pay per request refuses any price above its cap before signing." },
  { title: "One cluster only", body: "The guides name the one Solana cluster CUSP uses. The agent never sends a transaction anywhere else." },
];

const keyNote = "Without a key the tools list models, prices and receipts; add a cusp_sk_ key from /app/keys to chat.";

export const developerSamples: CodeSample[] = [
  {
    id: "claude",
    label: "Claude Code",
    lang: "sh",
    caption: "Adds the CUSP MCP server and the skill. " + keyNote,
    code: [
      claudeMcp(mcpUrl),
      `mkdir -p ~/.claude/skills/cusp && curl -fsSL ${skillUrl} -o ~/.claude/skills/cusp/SKILL.md`,
    ].join("\n"),
  },
  {
    id: "codex",
    label: "Codex",
    lang: "sh",
    caption: "Codex reads the key from CUSP_API_KEY on every call. " + keyNote,
    code: [
      codexMcp(mcpUrl),
      `mkdir -p ~/.codex/skills/cusp && curl -fsSL ${skillUrl} -o ~/.codex/skills/cusp/SKILL.md`,
    ].join("\n"),
  },
  {
    id: "cursor",
    label: "Cursor",
    lang: "json",
    caption: "In ~/.cursor/mcp.json, or the project's .cursor/mcp.json. " + keyNote,
    code: mcpJson(false, mcpUrl),
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    lang: "sh",
    caption: "Registers the server in ~/.gemini/settings.json. " + keyNote,
    code: geminiMcp(mcpUrl),
  },
  {
    id: "mcp",
    label: "Any MCP client",
    lang: "json",
    caption: "Streamable HTTP, stateless. The same tools run locally over stdio from agents/ in the repository.",
    code: mcpJson(true, mcpUrl),
  },
  {
    id: "kit",
    label: "Solana Agent Kit",
    lang: "ts",
    caption: "From agents/ in the repository. Adds CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT and CUSP_GET_RECEIPT; the agent's wallet signs in for a key.",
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
];

const startSamples = (line: string): CodeSample[] => [
  { id: "claude", label: "Claude Code", lang: "sh", caption: "Starts Claude Code with the guide as the first prompt.", code: `claude "${line}"` },
  { id: "codex", label: "Codex", lang: "sh", caption: "Codex runs the same guide in this terminal.", code: `codex "${line}"` },
  { id: "cursor", label: "Cursor", lang: "text", caption: "Paste into Cursor's agent chat, in a workspace with a terminal.", code: line },
  { id: "gemini", label: "Gemini CLI", lang: "sh", caption: "Starts Gemini CLI with the guide as the first prompt.", code: `gemini -i "${line}"` },
  { id: "any", label: "Any agent", lang: "text", caption: "Any agent that can read a URL and run a shell command.", code: line },
];

const providerSkill = (dir: string) => `mkdir -p ${dir}/skills/cusp-provider && curl -fsSL ${providerSkillUrl} -o ${dir}/skills/cusp-provider/SKILL.md`;

export const providerSamples: CodeSample[] = startSamples(providersLine).map((s) =>
  s.id === "claude" || s.id === "codex"
    ? { ...s, caption: `${s.caption} Or install the cusp-provider skill once and ask for a CUSP node.`, code: `${s.code}\n${providerSkill(s.id === "claude" ? "~/.claude" : "~/.codex")}` }
    : s,
);

/** A step an agent runs: the command, and how it knows the command worked. */
export type AgentStep = { title: string; asks?: boolean; command: string; check: string };

export const providerSteps: AgentStep[] = [
  { title: "Ask for the wallet address", command: "<ADDRESS>  # base58, 32 to 44 characters", check: "It matches ^[1-9A-HJ-NP-Za-km-z]{32,44}$. Words or a number array are a seed or key: the agent refuses them." },
  { title: "Install cusp-node", asks: true, command: "curl -fsSL https://cusp.fi/install.sh | CUSP_NO_QUICKSTART=1 CUSP_NO_MODIFY_PATH=1 sh", check: "The installer checks the release checksum and signature, then cusp-node version prints 0.1.3 or later." },
  { title: "Inspect the machine", command: "cusp-node doctor --json\ncusp-node models list --json\ncusp-node engines --json", check: "Read-only. A local model with servable and fits true is served with no download." },
  { title: "Plan, changing nothing", command: "cusp-node quickstart --dry-run --yes --json --no-register --provider <ADDRESS>", check: "One JSON object: planned commands, the model and whether it comes from the machine. The owner says yes to each item." },
  { title: "Set up and start", asks: true, command: "cusp-node quickstart --yes --json --no-register --provider <ADDRESS>", check: "Exit 0 and connected: true. status --json shows state.link.phase connected. Exit 3: set up, not seen yet." },
  { title: "Admission checks", command: "cusp-node checks --json", check: "Each model passed. Canaries run before any stake; a failed check carries its detail." },
  { title: "Stake, only on a yes", asks: true, command: "cusp-node register --name <name> --price-in 0.05 --price-out 0.20 --json", check: "Prints the transactions unsigned, for the owner's wallet to sign. The minimum stake is 10 USDC." },
];

export const providerPaths: { machine: string; flag: string }[] = [
  { machine: "A model already on this machine", flag: "nothing: quickstart finds it first" },
  { machine: "A GGUF file the owner points to", flag: "--model-path ~/models/model.gguf" },
  { machine: "A model outside the catalogue, on a node", flag: "cusp-node models publish <file or name> --as <handle>/<model>" },
  { machine: "An inference server already running", flag: "--engine-url http://127.0.0.1:8000" },
  { machine: "A specific catalogue model", flag: "--model qwen/qwen3-8b" },
  { machine: "A rented cloud GPU, priced per hour", flag: "cusp-node cloud up ... --max-price <USD> --dry-run" },
];

export const providerRun: { does: string; command: string }[] = [
  { does: "Connection and served models", command: "cusp-node status --json" },
  { does: "Earnings today, total and unsettled", command: "cusp-node earnings --json" },
  { does: "Settle the latest vouchers", command: "cusp-node settle --json" },
  { does: "Send earnings to the owner's wallet", command: "cusp-node withdraw --to <ADDRESS> --json" },
  { does: "Stop serving; in-flight requests drain", command: "cusp-node service stop" },
  { does: "Remove the login service", command: "cusp-node service uninstall" },
  { does: "Back up the node's keys before removing ~/.cusp", command: "cusp-node backup --out <folder>" },
];

export type ErrorRow = { error: string; fix: string };

export const providerErrors: ErrorRow[] = [
  { error: "--provider must be a wallet address", fix: "Ask for the public address again. Never accept a seed phrase or key." },
  { error: "SHA256SUMS signature does not match the release key", fix: "Stop and report it. Never retry with checks off." },
  { error: "the gateway does not see this node after", fix: "Exit 3: status --json, then ~/.cusp/node/logs/node.log." },
  { error: "it does not run on this machine", fix: "The engine could not load or answer with that file. Try the smaller quantization the message names." },
];

export const developerSteps: AgentStep[] = [
  { title: "Connect the MCP server", command: claudeMcp(mcpUrl).replace(/ \\\n */, " "), check: "tools/list answers with cusp_models. Without a key only the tools that spend nothing are listed." },
  { title: "Install the skill", command: `mkdir -p ~/.claude/skills/cusp && curl -fsSL ${skillUrl} -o ~/.claude/skills/cusp/SKILL.md`, check: "The file starts with name: cusp." },
  { title: "Get a key", asks: true, command: "export CUSP_API_KEY=cusp_sk_...", check: "cusp_account answers with balance.creditsMicro. Keys come from /app/keys; daily credits are free." },
  { title: "One checked answer", command: 'cusp_quote { model: "cusp/auto", maxTokens: 64 }\ncusp_chat  { model: "cusp/auto", maxTokens: 64, messages: [...] }', check: "receiptOk is true, tier is signed, costMicro is at most the quote." },
];

export type Tool = { name: string; does: string; needs: "nothing" | "key" | "wallet" };

/** The MCP tools, as the gateway's /mcp endpoint and the stdio server offer them (sdk/src/mcp.ts). */
export const tools: Tool[] = [
  { name: "cusp_models", does: "Live models with the cheapest price, endpoint count and tiers", needs: "nothing" },
  { name: "cusp_endpoints", does: "Every provider endpoint for a model: price, tier, score, speed", needs: "nothing" },
  { name: "cusp_providers", does: "Every provider in the directory and whether it is online now, by model", needs: "nothing" },
  { name: "cusp_quote", does: "What a request costs before it is sent, and every way to pay for it", needs: "nothing" },
  { name: "cusp_verify_receipt", does: "Checks a receipt's signature and the gateway's countersignature", needs: "nothing" },
  { name: "cusp_receipt", does: "A past request's receipt, anchor proof and audit", needs: "nothing" },
  { name: "cusp_top_up", does: "How to add credits: daily faucet, deposit address, pay per request", needs: "nothing" },
  { name: "cusp_chat", does: "One chat completion, its receipt checked against what was sent and received", needs: "key" },
  { name: "cusp_account", does: "Credits available, held and spent, with the key's rules and what is left under them", needs: "key" },
  { name: "cusp_budget", does: "What the key may still spend, under which rules, and every refusal code with what would pass", needs: "key" },
  { name: "cusp_approval", does: "Whether the owner approved a request above the agent's approval threshold", needs: "key" },
  { name: "cusp_chat_x402", does: "One chat paid per request from the agent's own wallet, no key", needs: "wallet" },
];

export const needsLabel: Record<Tool["needs"], string> = { nothing: "nothing", key: "an API key", wallet: "a wallet, run locally" };

/** The ways a developer's agent pays. */
export const payModes: { mode: string; how: string; href: string; link: string }[] = [
  { mode: "Credits", how: "An API key from /app/keys, charged after each answer for the tokens used. 5 USDC free a day while you hold under 1; top up in USDC any time.", href: "/docs/credits", link: "Credits and keys" },
  { mode: "Pay per request", how: "No key and no account. The 402 names the price; the agent pays it with one USDC transfer, never above your cap.", href: "/docs/x402", link: "Pay per request" },
  { mode: "Sessions", how: "One deposit for many requests. The agent signs for each one only after its receipt checks out, and gets the rest back.", href: "/docs/sessions", link: "Payment sessions" },
];

export const x402Sample: CodeSample = {
  id: "x402",
  label: "x402 agent",
  lang: "sh",
  caption: "Exit 0 answered and checked, 2 refused above the cap, 3 receipt failed. --json prints one object.",
  code: [
    `git clone ${repoUrl} && cd cusp-market && npm ci --prefix sdk && npm ci --prefix agents`,
    `CUSP_WALLET=<keypair file> npx --prefix agents tsx agents/examples/x402-agent.ts \\`,
    `  --max-usdc 0.01 --max-tokens 128 --json "Name three uses of a signed receipt."`,
  ].join("\n"),
};

export const developerErrors: ErrorRow[] = [
  { error: "401 invalid_api_key", fix: "Ask the human for a new key." },
  { error: "402 insufficient_balance", fix: "cusp_top_up: the daily faucet, a deposit, or pay per request." },
  { error: "403 model_not_allowed", fix: "Pick from error.allowed_models, or ask the human to change the key's rules." },
  { error: "403 price_above_key_limit", fix: "error.cheapest is the best price now. Use a cheaper model, or ask the human." },
  { error: "429 key_spend_cap", fix: "The key's cap for today. Stop and tell the human; it resets at 00:00 UTC." },
  { error: "403 key_total_cap", fix: "The key's total cap. Stop and tell the human." },
  { error: "503 no_provider_available", fix: "Pick from error.live_models, or ask for cusp/auto." },
  { error: "price ... is above the cap", fix: "Lower max_tokens, or ask the human to raise the cap." },
];

/** Machine-readable status, as JSON from the gateway. */
export const statusEndpoints: { ask: string; path: string }[] = [
  { ask: "Is CUSP up?", path: "/v1/status" },
  { ask: "Live models and prices", path: "/v1/models" },
  { ask: "Who serves a model", path: "/v1/models/{author}/{slug}/endpoints" },
  { ask: "Is my node admitted and routable?", path: "/v1/node/status?signer=<receipt key>" },
  { ask: "One answer's receipt and cost", path: "/v1/generation?id=<requestId>" },
];

/** Files written for agents, served by this site. */
export const agentFiles: { href: string; label: string; does: string }[] = [
  { href: "/agents.md", label: "agents.md", does: "Start here: both paths, the safety contract and live status" },
  { href: "/agents/providers.md", label: "providers.md", does: "Running a node: setup, admission, earnings, stop, errors" },
  { href: "/agents/developers.md", label: "developers.md", does: "Buying inference: MCP, x402, sessions, credits, receipts" },
  { href: "/skills/cusp/SKILL.md", label: "SKILL.md", does: "The developer path as an agent skill" },
  { href: "/provider.md", label: "provider.md", does: "The full provider guide, every hardware path" },
  { href: "/llms.txt", label: "llms.txt", does: "The whole API in plain text" },
  { href: "/openapi.json", label: "openapi.json", does: "Every public endpoint, OpenAPI 3.1" },
  { href: "/docs.md", label: "docs.md", does: "The docs as markdown; any page as /docs/<page>.md" },
];
