/**
 * Code samples for the agents section. Each runs against the public CUSP API (`apiBase`); the MCP and Agent Kit
 * samples run from a clone of the repo (agents/README.md).
 */
import { apiBase, repoUrl } from "@/lib/site";

export type Snippet = { id: string; label: string; lang: string; status: "Available" | "Building"; code: string };

export const snippets: Snippet[] = [
  {
    id: "openai",
    label: "OpenAI SDK",
    lang: "ts",
    status: "Available",
    code: `import OpenAI from "openai";

const base = "${apiBase}/v1";
const cusp = new OpenAI({
  baseURL: base,
  apiKey: process.env.CUSP_API_KEY,
});
const res = await cusp.chat.completions.create({
  model: "openai/gpt-oss-20b",
  messages: [{ role: "user", content: "Summarise this ticket" }],
  provider: { sort: "price", min_tier: "signed" },
});
// CUSP adds a cusp object: provider, tier, cost and the signed receipt
const { cusp: meta } = res as any;
console.log(meta.provider, meta.tier, meta.receipt);`,
  },
  {
    id: "mcp",
    label: "MCP",
    lang: "sh",
    status: "Available",
    code: `git clone ${repoUrl} && cd cusp-market
npm ci --prefix sdk && npm ci --prefix agents

# Claude Code; any MCP client takes the same command
claude mcp add cusp --env CUSP_API_KEY=cusp_sk_... \\
  -- npx tsx "$PWD/agents/src/mcp/server.ts"

# Tools: cusp_models, cusp_endpoints, cusp_chat,
#        cusp_receipt, cusp_account`,
  },
  {
    id: "agent-kit",
    label: "Agent Kit",
    lang: "ts",
    status: "Available",
    code: `import { SolanaAgentKit } from "solana-agent-kit";
import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(wallet, rpcUrl, {})
  .use(createCuspPlugin({ maxTokensPerRequest: 512 }));

const r = await agent.methods.cuspChat(agent, {
  model: "openai/gpt-oss-20b",
  messages: [{ role: "user", content: "Summarise CUSP" }],
});
// r.text, r.provider, r.tier, r.costMicro, r.receiptOk`,
  },
  {
    id: "curl",
    label: "curl",
    lang: "sh",
    status: "Available",
    code: `curl ${apiBase}/v1/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"openai/gpt-oss-20b",
       "messages":[{"role":"user","content":"Hello"}],
       "provider":{"sort":"latency"}}'`,
  },
];
