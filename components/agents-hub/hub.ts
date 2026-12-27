/**
 * Copy and snippets for /agents and its two guides: /agents/buy (buy inference) and /agents/node (run a node). Each
 * guide has a three-step quickstart, steps that end with a check, tables of tools and errors, and one prompt to hand
 * an agent. The machine entry is public/agents.md, which links public/agents/providers.md (shared through
 * lib/cusp/agent-setup.ts) and developers.md; agents-hub.test.mts keeps these in step with those files, the skill,
 * the MCP tool list and the refusal codes in docs/agent-wallets.md.
 */
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import { agentPrompt, autoModel, base, claudeMcp, codexMcp, exampleModel, geminiMcp, mcpJson } from "@/components/developers/samples";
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
  { title: "No keys, no seeds", body: "It never asks for, reads or prints a private key or seed phrase." },
  { title: "You say yes first", body: "Installs, downloads, staking and the first spend wait for you." },
  { title: "Hard spend caps", body: "A key stops at its cap on CUSP's side, whatever the agent does." },
  { title: "One cluster only", body: "It never sends a transaction outside the Solana cluster CUSP uses." },
];

/** The one command on the hub's buy card. */
export const buyStarter = claudeMcp(mcpUrl).replace(/ \\\n */, " ");

const keyNote = "Without a key the tools list models, prices and receipts; add a cusp_sk_ key from /app/keys to chat.";

const skill = (dir: string) => `export CUSP_API_KEY=cusp_sk_...\nmkdir -p ${dir}/skills/cusp && curl -fsSL ${skillUrl} -o ${dir}/skills/cusp/SKILL.md`;

/** Step 1 of the buy quickstart: the key in the environment, and the skill where the tool has a folder for one. */
export const installSamples: CodeSample[] = [
  { id: "claude", label: "Claude Code", lang: "sh", code: skill("~/.claude") },
  { id: "codex", label: "Codex", lang: "sh", code: skill("~/.codex") },
  { id: "any", label: "Any other agent", lang: "sh", caption: "The skill is optional: the tools describe themselves.", code: "export CUSP_API_KEY=cusp_sk_..." },
];

/** Step 3 of the buy quickstart: what is left, what this costs, then one answer. */
export const firstRequest: CodeSample = {
  id: "first",
  label: "Tool calls",
  lang: "ts",
  code: `cusp_budget {}\ncusp_quote  { model: "${autoModel}", maxTokens: 64 }\ncusp_chat   { model: "${autoModel}", maxTokens: 64, messages: [{ role: "user", content: "Say hello in five words." }] }`,
};

export const developerSamples: CodeSample[] = [
  {
    id: "claude",
    label: "Claude Code",
    lang: "sh",
    caption: keyNote,
    code: claudeMcp(mcpUrl),
  },
  {
    id: "codex",
    label: "Codex",
    lang: "sh",
    caption: "Codex reads the key from CUSP_API_KEY on every call. " + keyNote,
    code: codexMcp(mcpUrl),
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

/** The three steps of the node quickstart, for someone running it by hand. */
export const nodeQuickstart: { title: string; body: string; sample: CodeSample }[] = [
  { title: "Install", body: "One program. The installer checks the release's checksum and signature before it runs.", sample: { id: "install", label: "Install", lang: "sh", code: providerSteps[1]!.command } },
  {
    title: "Connect",
    body: "Look at the plan first, then run it. Use your own wallet's public address; earnings go there.",
    sample: { id: "connect", label: "Connect", lang: "sh", code: `${providerSteps[3]!.command}\n${providerSteps[4]!.command}` },
  },
  {
    title: "First requests",
    body: "CUSP sends the node test requests before any buyer does, and before any stake. When each model says passed, the owner can register it.",
    sample: { id: "checks", label: "First requests", lang: "sh", code: providerSteps[5]!.command },
  },
];

export type ErrorRow = { code: string; status?: number; means: string; fix: string };

export const providerErrors: ErrorRow[] = [
  { code: "--provider must be a wallet address", means: "What was given is not a public address.", fix: "Ask for the public address again. Never accept a seed phrase or key." },
  { code: "SHA256SUMS signature does not match the release key", means: "The download is not the release CUSP signed.", fix: "Stop and report it. Never retry with checks off." },
  { code: "the gateway does not see this node after", means: "Exit 3: set up, but not connected yet.", fix: "Run status --json, then read ~/.cusp/node/logs/node.log." },
  { code: "it does not run on this machine", means: "The engine could not load that file or answer with it.", fix: "Try the smaller quantization the message names." },
];

export const developerSteps: AgentStep[] = [
  { title: "Connect the MCP server", command: claudeMcp(mcpUrl).replace(/ \\\n */, " "), check: "tools/list answers with cusp_models. Without a key only the tools that spend nothing are listed." },
  { title: "Install the skill", command: `mkdir -p ~/.claude/skills/cusp && curl -fsSL ${skillUrl} -o ~/.claude/skills/cusp/SKILL.md`, check: "The file starts with name: cusp." },
  { title: "Get a key", asks: true, command: "export CUSP_API_KEY=cusp_sk_...", check: "cusp_account answers with balance.creditsMicro. Keys come from /app/keys; daily credits are free." },
  { title: "One checked answer", command: 'cusp_quote { model: "cusp/auto", maxTokens: 64 }\ncusp_chat  { model: "cusp/auto", maxTokens: 64, messages: [...] }', check: "receiptOk is true, tier is signed, costMicro is at most the quote." },
];

export type Tool = { name: string; does: string; needs: "nothing" | "key" | "wallet" | "session"; example: string };

/** The MCP tools, as the gateway's /mcp endpoint and the stdio server offer them (sdk/src/mcp.ts). */
export const tools: Tool[] = [
  { name: "cusp_models", does: "Live models with price, provider count and tiers", needs: "nothing", example: "cusp_models {}" },
  { name: "cusp_endpoints", does: "Who serves a model: price, tier, score, speed", needs: "nothing", example: 'cusp_endpoints { model: "qwen/qwen3-8b" }' },
  { name: "cusp_providers", does: "Every provider, and whether it is online now", needs: "nothing", example: "cusp_providers {}" },
  { name: "cusp_quote", does: "What a request can cost before it is sent", needs: "nothing", example: 'cusp_quote { model: "cusp/auto", maxTokens: 64 }' },
  { name: "cusp_verify_receipt", does: "Checks a receipt's two signatures", needs: "nothing", example: 'cusp_verify_receipt { requestId: "..." }' },
  { name: "cusp_receipt", does: "A past request's receipt, anchor proof and audit", needs: "nothing", example: 'cusp_receipt { requestId: "..." }' },
  { name: "cusp_top_up", does: "How to add credits; moves no money itself", needs: "nothing", example: "cusp_top_up {}" },
  { name: "cusp_chat", does: "One answer, with its receipt checked", needs: "key", example: 'cusp_chat { model: "cusp/auto", messages: [...] }' },
  { name: "cusp_account", does: "Credits available, held and spent, with the key's rules", needs: "key", example: "cusp_account {}" },
  { name: "cusp_budget", does: "What the key may still spend, and every refusal code", needs: "key", example: "cusp_budget {}" },
  { name: "cusp_approval", does: "Whether the owner approved a request above the threshold", needs: "key", example: 'cusp_approval { approvalId: "..." }' },
  { name: "cusp_chat_x402", does: "One answer paid from the agent's own wallet, no key", needs: "wallet", example: 'cusp_chat_x402 { model: "cusp/auto", messages: [...] }' },
  { name: "cusp_session_chat", does: "One answer paid from a deposit made once, for what it cost", needs: "session", example: 'cusp_session_chat { model: "cusp/auto", messages: [...] }' },
  { name: "cusp_session_status", does: "The session's deposit, spend and what is left", needs: "session", example: "cusp_session_status {}" },
  { name: "cusp_session_refund", does: "Closes the session; the unused deposit goes back to the wallet", needs: "session", example: "cusp_session_refund {}" },
];

export const needsLabel: Record<Tool["needs"], string> = { nothing: "nothing", key: "a key", wallet: "a wallet, run locally", session: "a wallet and a session cap, run locally" };

/** The ways a developer's agent pays, side by side. */
export const payModes: { mode: string; best: string; need: string; charged: string; limit: string; href: string; link: string }[] = [
  { mode: "Credits", best: "Most agents", need: "An API key", charged: "After each answer, for the tokens used", limit: "The key's own caps and rules", href: "/docs/credits", link: "Credits and keys" },
  { mode: "Pay per request", best: "One-off calls, no account", need: "A Solana wallet", charged: "Per request: the price the 402 names, or only what the answer cost", limit: "The most the agent may pay, checked before it signs", href: "/docs/x402", link: "Pay per request" },
  { mode: "Deposit once", best: "An agent making many calls, no account", need: "A Solana wallet and one deposit", charged: "After each answer, for the tokens used", limit: "The deposit; the rest comes back", href: "/docs/x402", link: "One deposit, many requests" },
  { mode: "Sessions", best: "Many requests from a wallet", need: "A Solana wallet and one deposit", charged: "A signed total after each answer whose receipt checks out", limit: "The deposit; the rest comes back", href: "/docs/sessions", link: "Payment sessions" },
];

/** The same key in the agent framework you already use. The full versions are in agents/examples/frameworks. */
export const frameworkSamples: CodeSample[] = [
  {
    id: "claude-agent-sdk",
    label: "Claude Agent SDK",
    lang: "ts",
    caption: "npm install @anthropic-ai/claude-agent-sdk. Claude is the agent; CUSP is its tool for buying answers.",
    code: `import { query } from "@anthropic-ai/claude-agent-sdk";

const cusp = {
  type: "http" as const,
  url: "${mcpUrl}",
  headers: { Authorization: \`Bearer \${process.env.CUSP_API_KEY}\` },
};

for await (const m of query({
  prompt: "Call cusp_budget, then ask ${exampleModel} for three uses of a signed receipt with cusp_chat.",
  options: { mcpServers: { cusp }, allowedTools: ["mcp__cusp__cusp_budget", "mcp__cusp__cusp_chat"] },
})) {
  if (m.type === "result" && m.subtype === "success") console.log(m.result);
}`,
  },
  {
    id: "langgraph",
    label: "LangGraph",
    lang: "ts",
    caption: "npm install @langchain/langgraph @langchain/openai @langchain/core",
    code: `import { MessagesAnnotation, START, StateGraph } from "@langchain/langgraph";
import { ChatOpenAICompletions } from "@langchain/openai";

const model = new ChatOpenAICompletions({
  model: "${exampleModel}",
  apiKey: process.env.CUSP_API_KEY,
  maxTokens: 256,
  configuration: { baseURL: "${base}" },
});

const graph = new StateGraph(MessagesAnnotation)
  .addNode("agent", async (s) => ({ messages: [await model.invoke(s.messages)] }))
  .addEdge(START, "agent")
  .compile();

const out = await graph.invoke({ messages: [{ role: "user", content: "Name three uses of a signed receipt." }] });
console.log(out.messages.at(-1)?.content);`,
  },
  {
    id: "vercel-ai-sdk",
    label: "Vercel AI SDK",
    lang: "ts",
    caption: "npm install ai @ai-sdk/openai-compatible",
    code: `import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

const cusp = createOpenAICompatible({
  name: "cusp",
  baseURL: "${base}",
  apiKey: process.env.CUSP_API_KEY,
});

const { text } = await generateText({
  model: cusp("${exampleModel}"),
  prompt: "Name three uses of a signed receipt.",
  maxOutputTokens: 256,
});
console.log(text);`,
  },
  {
    id: "agents-sdk",
    label: "Agents SDK",
    lang: "ts",
    caption: "npm install @openai/agents openai",
    code: `import { Agent, OpenAIChatCompletionsModel, run, setTracingDisabled } from "@openai/agents";
import OpenAI from "openai";

setTracingDisabled(true); // traces would go to the SDK vendor

const client = new OpenAI({ baseURL: "${base}", apiKey: process.env.CUSP_API_KEY });
const agent = new Agent({
  name: "Researcher",
  model: new OpenAIChatCompletionsModel(client, "${exampleModel}"),
  modelSettings: { maxTokens: 256 },
});

const result = await run(agent, "Name three uses of a signed receipt.");
console.log(result.finalOutput);`,
  },
];

export const frameworksUrl = `${repoUrl}/tree/main/agents/examples/frameworks`;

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

/** What the gateway refuses with: every code in docs/agent-wallets.md, the ones an agent meets most first. */
export const developerErrors: ErrorRow[] = [
  { code: "key_spend_cap", status: 429, means: "The key's cap for today is reached.", fix: "Stop and tell the owner; it resets at 00:00 UTC. A cheaper request may still fit." },
  { code: "key_total_cap", status: 403, means: "The key's total cap is reached.", fix: "Stop and tell the owner, who can raise it." },
  { code: "request_cap", status: 403, means: "This request could cost more than the key allows for one.", fix: "Lower max_tokens, or shorten the prompt." },
  { code: "approval_required", status: 403, means: "This request needs the owner's yes first.", fix: "Tell the owner, wait for approved, then resend the same request with the approval id." },
  { code: "model_not_allowed", status: 403, means: "The key may not use this model.", fix: "Pick one from error.allowed_models, or ask for cusp/auto." },
  { code: "price_above_key_limit", status: 403, means: "Every offer is above the key's maximum price.", fix: "error.cheapest is the best price now. The owner can raise the limit." },
  { code: "insufficient_balance", status: 402, means: "The account has too few credits.", fix: "Call cusp_top_up: daily free credits, a deposit, or pay per request." },
  { code: "agent_rate_limit", status: 429, means: "Too many requests this minute.", fix: "Wait error.retry_after_s seconds." },
  { code: "no_provider_available", status: 503, means: "Nobody serves this model right now.", fix: "Pick one from error.live_models, or ask for cusp/auto." },
  { code: "invalid_api_key", status: 401, means: "The key is wrong or was never made.", fix: "Ask the owner for a new key." },
  { code: "agent_revoked", status: 401, means: "The owner revoked this key.", fix: "Nothing will pass. Stop." },
  { code: "policy_hash_mismatch", status: 403, means: "The rules changed and the owner has not signed them on Solana.", fix: "Stop and tell the owner to sign the new rules." },
  { code: "agent_not_registered", status: 403, means: "Solana holds no registration for this agent.", fix: "The owner registers it on the agents page." },
  { code: "agent_owner_mismatch", status: 403, means: "Solana names another owner for this agent.", fix: "Stop and tell the owner." },
  { code: "chain_unavailable", status: 503, means: "Solana did not answer, so the agent's rules could not be checked.", fix: "Wait a minute and try again." },
  { code: "agent_paused", status: 403, means: "The owner paused this agent.", fix: "Wait for the owner to resume it." },
  { code: "agents_stopped", status: 403, means: "The owner stopped every agent on the account.", fix: "Wait for the owner to resume them." },
  { code: "agent_expired", status: 403, means: "The key is past its end date.", fix: "The owner can move the date." },
  { code: "provider_not_allowed", status: 403, means: "No allowed provider serves this now.", fix: "Wait for one to come online, or the owner widens the list." },
  { code: "tier_not_allowed", status: 403, means: "No provider at the required tier serves this model.", fix: "error.best_tier is the best now. Try another model." },
  { code: "approval_invalid", status: 403, means: "The approval cannot be used: error.reason says why, such as denied_by_owner or not_approved_in_time.", fix: "If denied, stop. Otherwise send the request without it to ask again." },
  { code: "daily_spend_cap", status: 429, means: "The account's own daily cap is reached.", fix: "Wait for 00:00 UTC." },
];

/** How many of them are shown before "all codes". */
export const COMMON_ERRORS = 9;

/** Machine-readable status, as JSON from the gateway: the ones that need no id. */
export const statusEndpoints: { label: string; path: string }[] = [
  { label: "gateway", path: "/v1/status" },
  { label: "models and prices", path: "/v1/models" },
  { label: "providers", path: "/v1/providers" },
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
