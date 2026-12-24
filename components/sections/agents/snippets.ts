/**
 * Code samples for the agents section. Each runs against the public CUSP API (`apiBase`); the MCP and Agent Kit
 * samples run from a clone of the repo (agents/), whose v2 tools are being built.
 */
import { apiBase } from "@/lib/site";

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
  model: "qwen/qwen3-8b",
  messages: [{ role: "user", content: "Summarise this ticket" }],
  provider: { sort: "price", min_tier: "signed" },
});
// The provider's signed receipt for this exact request:
const gen = await (await fetch(\`\${base}/generation?id=\${res.id}\`)).json();
console.log(gen.provider, gen.tier, gen.receipt);`,
  },
  {
    id: "mcp",
    label: "MCP",
    lang: "json",
    status: "Building",
    code: `{
  "mcpServers": {
    "cusp": {
      "command": "npx",
      "args": ["tsx", "cusp-market/agents/src/mcp/server.ts"],
      "env": {
        "CUSP_GATEWAY": "${apiBase}",
        "CUSP_RPC": "<your Solana RPC URL>"
      }
    }
  }
}`,
  },
  {
    id: "agent-kit",
    label: "Agent Kit",
    lang: "ts",
    status: "Building",
    code: `import { SolanaAgentKit } from "solana-agent-kit";
import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(wallet, rpcUrl, {})
  .use(createCuspPlugin({ gatewayUrl: "${apiBase}" }));
// The agent discovers models, pays per request and checks receipts.`,
  },
  {
    id: "curl",
    label: "curl",
    lang: "sh",
    status: "Available",
    code: `curl ${apiBase}/v1/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"qwen/qwen3-8b",
       "messages":[{"role":"user","content":"Hello"}],
       "provider":{"sort":"latency"}}'`,
  },
];
