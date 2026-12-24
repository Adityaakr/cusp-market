/**
 * Copyable code for developers and agents. The OpenAI-compatible base URL works today with any SDK or agent
 * framework that takes one; the receipt rides on the final stream chunk as `cusp` (docs/spec.md section 4).
 */

export interface SnippetInput {
  baseUrl: string;
  model: string;
  provider?: Record<string, unknown> | null;
  prompt?: string;
}

const KEY = "CUSP_API_KEY";

function providerLine(p: Record<string, unknown> | null | undefined, indent: string, py = false): string {
  if (!p) return "";
  const json = JSON.stringify(p);
  return py ? `${indent}extra_body={"provider": ${json.replace(/true/g, "True").replace(/false/g, "False").replace(/null/g, "None")}},\n` : `${indent}// @ts-expect-error CUSP routing options (OpenRouter's field names)\n${indent}provider: ${json},\n`;
}

export function openaiTs({ baseUrl, model, provider, prompt = "Hello!" }: SnippetInput): string {
  return `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${baseUrl}/v1", apiKey: process.env.${KEY} });

const stream = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: ${JSON.stringify(prompt)} }],
${providerLine(provider, "  ")}  stream: true,
  stream_options: { include_usage: true },
});
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
  // The last chunk carries the signed receipt: (chunk as any).cusp.receipt
}`;
}

export function curl({ baseUrl, model, provider, prompt = "Hello!" }: SnippetInput): string {
  const body: Record<string, unknown> = { model, messages: [{ role: "user", content: prompt }] };
  if (provider) body.provider = provider;
  return `curl ${baseUrl}/v1/chat/completions \\
  -H "Authorization: Bearer $${KEY}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body).replace(/'/g, "'\\''")}'`;
}

export function python({ baseUrl, model, provider, prompt = "Hello!" }: SnippetInput): string {
  return `from openai import OpenAI
import os

client = OpenAI(base_url="${baseUrl}/v1", api_key=os.environ["${KEY}"])
r = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": ${JSON.stringify(prompt)}}],
${providerLine(provider, "    ", true)})
print(r.choices[0].message.content)
print(r.model_extra["cusp"]["receipt"])  # signed by the node that served it`;
}

/** Vercel AI SDK, for agents built on it. */
export function aiSdk({ baseUrl, model }: SnippetInput): string {
  return `import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

const cusp = createOpenAICompatible({ name: "cusp", baseURL: "${baseUrl}/v1", apiKey: process.env.${KEY} });
const { text } = await generateText({ model: cusp("${model}"), prompt: "Summarise these tickets…" });`;
}

/** MCP client config. The tools are served by agents/src/mcp/server.ts. */
export function mcpConfig({ baseUrl }: SnippetInput): string {
  return JSON.stringify(
    {
      mcpServers: {
        cusp: {
          command: "npx",
          args: ["tsx", "agents/src/mcp/server.ts"],
          env: { CUSP_GATEWAY: baseUrl, [KEY]: "cusp_sk_…", CUSP_MAX_PRICE_PER_M: "200000" },
        },
      },
    },
    null,
    2,
  );
}

/** Environment for any OpenAI-compatible tool (Claude Code proxies, LangChain, LlamaIndex, Agent Kit's OpenAI). */
export function envVars({ baseUrl }: SnippetInput): string {
  return `export OPENAI_BASE_URL="${baseUrl}/v1"
export OPENAI_API_KEY="$${KEY}"`;
}
