/**
 * Claude, through the Claude Agent SDK (@anthropic-ai/claude-agent-sdk), buying inference on CUSP as a tool. Claude is
 * the agent; CUSP's MCP server (agents/src/mcp/server.ts, over stdio) gives it the CUSP tools, and nothing else: no
 * shell, no files. The server holds a key that may spend at most CUSP_CAP_MICRO and a budget of its own of the same
 * amount, so Claude cannot spend past either. It reads its budget, buys one answer from an open-weight model, and
 * every answer's receipt is checked afterwards.
 *
 * Claude runs with the Claude Code login on this machine, or ANTHROPIC_API_KEY.
 *
 *   npm run claude-agent-sdk            # CUSP_WALLET=~/wallet.json, or CUSP_API_KEY=cusp_sk_..., or neither (throwaway wallet)
 *   npm run claude-agent-sdk -- --json  # print the report as JSON
 */
import { fileURLToPath } from "node:url";

import { query } from "@anthropic-ai/claude-agent-sdk";

import { runExample, type Answer } from "./cusp";

const SERVER = fileURLToPath(new URL("../../src/mcp/server.ts", import.meta.url));
const TSX = fileURLToPath(new URL("node_modules/.bin/tsx", import.meta.url));
const TOOLS = ["cusp_budget", "cusp_models", "cusp_providers", "cusp_quote", "cusp_chat", "cusp_verify_receipt"].map((t) => `mcp__cusp__${t}`);

await runExample("claude-agent-sdk", async (cusp) => {
  const prompt = [
    "You have CUSP tools for buying inference from an open marketplace, with a fixed spending budget.",
    `1. Call cusp_budget and note what you may spend.`,
    `2. Call cusp_chat once with model "${cusp.model}", maxTokens 200, thinking false, and the user message: "In one sentence, why should an AI answer come with a signed receipt?"`,
    "3. Reply with four lines: the answer text, the provider, the cost in micro-USDC, and whether receiptOk was true.",
    "Do not call cusp_chat more than once.",
  ].join("\n");

  let final: string | null = null;
  for await (const m of query({
    prompt,
    options: {
      tools: [],
      allowedTools: TOOLS,
      settingSources: [],
      strictMcpConfig: true,
      maxTurns: 8,
      mcpServers: {
        cusp: {
          type: "stdio",
          command: TSX,
          args: [SERVER],
          env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CUSP_API_URL: cusp.baseUrl, CUSP_API_KEY: cusp.key, CUSP_BUDGET_MICRO: cusp.capMicro.toString(), CUSP_MAX_TOKENS: String(cusp.maxTokens) },
        },
      },
    },
  })) {
    // Each cusp_chat result names its request: the run checks those receipts itself afterwards.
    if (m.type === "user" && Array.isArray(m.message.content)) {
      for (const block of m.message.content) {
        if (block.type !== "tool_result") continue;
        const text = Array.isArray(block.content) ? block.content.map((c) => ("text" in c ? c.text : "")).join("") : String(block.content ?? "");
        try {
          const r = JSON.parse(text) as Partial<Answer> & { requestId?: string; receiptOk?: boolean };
          if (r.requestId && r.receiptOk !== undefined) cusp.answers.push({ requestId: r.requestId, model: r.model ?? null, provider: r.provider ?? null, tier: r.tier ?? null, costMicro: r.costMicro ?? null, receiptUrl: r.receiptUrl ?? null, budgetLeftMicro: r.budgetLeftMicro ?? null });
        } catch {
          /* not a chat result */
        }
      }
    }
    if (m.type === "result") {
      if (m.subtype !== "success") throw new Error(`the agent stopped: ${m.subtype}`);
      final = m.result;
    }
  }
  return final;
});
