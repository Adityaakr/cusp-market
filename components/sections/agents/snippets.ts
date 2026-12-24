/**
 * Code samples for "Change one line, get a receipt". Each runs against the public CUSP API (`apiBase`) with a live
 * model; `mark` is the one line that differs from a call to any other chat-completions endpoint. The MCP and Agent Kit
 * samples run from a clone of the repo (agents/README.md).
 */
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import { apiBase, repoUrl } from "@/lib/site";

const base = `${apiBase}/v1`;
export const exampleModel = "google/gemma-4-26b-a4b-it";

export const snippets: CodeSample[] = [
  {
    id: "js",
    label: "JavaScript",
    lang: "ts",
    mark: [4],
    code: `import OpenAI from "openai";

const cusp = new OpenAI({
  baseURL: "${base}",
  apiKey: process.env.CUSP_API_KEY,
});

const res = await cusp.chat.completions.create({
  model: "${exampleModel}",
  messages: [{ role: "user", content: "Summarise this ticket" }],
  provider: { sort: "price", min_tier: "signed" },
});

const { cusp: meta } = res as any; // provider, tier, cost, receipt
console.log(meta.provider, meta.tier, meta.costMicro);`,
  },
  {
    id: "py",
    label: "Python",
    lang: "py",
    mark: [5],
    code: `import os
from openai import OpenAI

cusp = OpenAI(
    base_url="${base}",
    api_key=os.environ["CUSP_API_KEY"],
)

res = cusp.chat.completions.create(
    model="${exampleModel}",
    messages=[{"role": "user", "content": "Summarise this ticket"}],
    extra_body={"provider": {"sort": "price", "min_tier": "signed"}},
)

meta = res.model_extra["cusp"]  # provider, tier, cost, receipt
print(meta["provider"], meta["tier"], meta["costMicro"])`,
  },
  {
    id: "mcp",
    label: "MCP",
    lang: "sh",
    mark: [5],
    code: `git clone ${repoUrl} && cd cusp-market
npm ci --prefix sdk && npm ci --prefix agents

# Claude Code; any MCP client takes the same command
claude mcp add cusp --env CUSP_API_URL=${apiBase} \\
  --env CUSP_API_KEY=cusp_sk_... \\
  -- npx tsx "$PWD/agents/src/mcp/server.ts"

# Tools: cusp_models, cusp_endpoints, cusp_chat,
#        cusp_receipt, cusp_account`,
  },
  {
    id: "agent-kit",
    label: "Agent Kit",
    lang: "ts",
    mark: [5],
    code: `import { SolanaAgentKit } from "solana-agent-kit";
import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(wallet, rpcUrl, {}).use(
  createCuspPlugin({ baseUrl: "${apiBase}", maxTokensPerRequest: 512 }),
);

const r = await agent.methods.cuspChat(agent, {
  model: "${exampleModel}",
  messages: [{ role: "user", content: "Summarise CUSP" }],
});
// r.text, r.provider, r.tier, r.costMicro, r.receiptOk`,
  },
  {
    id: "curl",
    label: "curl",
    lang: "sh",
    mark: [1],
    code: `curl ${base}/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${exampleModel}",
       "messages": [{"role": "user", "content": "Hello"}],
       "provider": {"sort": "latency"}}'`,
  },
];
