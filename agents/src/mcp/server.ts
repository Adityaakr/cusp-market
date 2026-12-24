#!/usr/bin/env -S npx tsx
/**
 * CUSP MCP server: lets any MCP client (Claude Code, Codex, Cursor, pay's MCP host) find, pay for and check inference
 * on CUSP, the open marketplace for AI inference. Tools:
 *
 *   cusp_models       models with the cheapest live price, endpoint count and tiers         read-only
 *   cusp_endpoints    every provider endpoint for a model: price, quantization, tier, score   read-only
 *   cusp_chat         one chat completion, its receipt checked against what was sent and got  spends test credits
 *   cusp_receipt      a past request's receipt, countersignature, anchor and audit           read-only
 *   cusp_account      balance and spend of this server's account                             read-only
 *
 * and the resource cusp://llms.txt (the file the site serves at /llms.txt).
 *
 *   CUSP_API_KEY=cusp_sk_… npx tsx agents/src/mcp/server.ts
 *
 * Environment: CUSP_API_URL (default the public devnet gateway), CUSP_API_KEY, or CUSP_WALLET (a Solana keypair file
 * that signs in for a key, with starter test credits); without either only the read-only tools are offered.
 * CUSP_MAX_TOKENS (per-request ceiling, default 2048), CUSP_BUDGET_MICRO (total spend cap), CUSP_GATEWAY_KEY (pin).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { CuspBuyer } from "../buyer";

/** What the tools need from a buyer; CuspBuyer implements it, tests may pass a fake. */
export type BuyerPort = Pick<CuspBuyer, "models" | "endpoints" | "chat" | "generation" | "account" | "canSpend">;

export interface CuspMcpOptions {
  buyer: BuyerPort;
  llmsTxt?: string;
}

const LLMS_TXT_PATH = fileURLToPath(new URL("../../../public/llms.txt", import.meta.url));
const message = z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string() });
const providerPrefs = z
  .object({
    order: z.array(z.string()).optional(),
    only: z.array(z.string()).optional(),
    ignore: z.array(z.string()).optional(),
    sort: z.enum(["price", "throughput", "latency"]).optional(),
    quantizations: z.array(z.string()).optional(),
    max_price: z.object({ prompt: z.number().optional(), completion: z.number().optional() }).optional().describe("USDC per 1M tokens"),
    min_tier: z.enum(["signed", "metered", "audited", "re-executed", "upstream-attested"]).optional(),
  })
  .optional()
  .describe("OpenRouter-style provider preferences");
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: (e as Error).message }] });
const safe =
  <A extends unknown[]>(f: (...a: A) => Promise<unknown>) =>
  async (...a: A) => {
    try {
      return json(await f(...a));
    } catch (e) {
      return fail(e);
    }
  };

export function createCuspMcpServer(opts: CuspMcpOptions): McpServer {
  const server = new McpServer({ name: "cusp", version: "0.2.0" });
  const b = opts.buyer;

  server.registerTool(
    "cusp_models",
    {
      title: "CUSP models",
      description: "List the open-weight LLMs on CUSP, an open marketplace for AI inference, with the cheapest live price (USDC per 1M tokens, fees included), how many provider endpoints serve each, and their verification tiers.",
      annotations: { readOnlyHint: true },
    },
    safe(() => b.models()),
  );

  server.registerTool(
    "cusp_endpoints",
    {
      title: "CUSP providers for a model",
      description: "List every provider endpoint serving a CUSP model: price, quantization, context, verification tier, reputation score (bps), time to first token and tokens per second. Use it to choose with cusp_chat's provider preferences.",
      inputSchema: { model: z.string().describe("model id from cusp_models, e.g. qwen/qwen3-8b") },
      annotations: { readOnlyHint: true },
    },
    safe((i: { model: string }) => b.endpoints(i.model)),
  );

  server.registerTool(
    "cusp_receipt",
    {
      title: "CUSP receipt",
      description: "Look up a past CUSP request by its requestId: the provider's signed receipt, the gateway's countersignature, and once available the anchor proof and audit result.",
      inputSchema: { requestId: z.string() },
      annotations: { readOnlyHint: true },
    },
    safe((i: { requestId: string }) => b.generation(i.requestId)),
  );

  if (b.canSpend) {
    server.registerTool(
      "cusp_chat",
      {
        title: "Chat on CUSP",
        description:
          "Run one chat completion on CUSP and check its receipt: the provider's signature over this exact request and answer, and the gateway's countersignature over the cost. If the model has no live provider the closest live one answers: model names it and fallbackReason says why (provider.allow_fallbacks: false turns that off; model cusp/auto picks the best live model). Returns the text, provider, model manifest, tier, cost in micro-USDC (devnet test value) and receiptOk. The signed tier does not prove the model ran.",
        inputSchema: {
          model: z.string(),
          messages: z.array(message).min(1),
          maxTokens: z.number().int().positive().optional(),
          temperature: z.number().min(0).max(2).optional(),
          provider: providerPrefs,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      safe((i: Parameters<CuspBuyer["chat"]>[0]) => b.chat(i)),
    );

    server.registerTool(
      "cusp_account",
      {
        title: "CUSP account",
        description: "This server's CUSP account: credits, held and spent (micro-USDC, devnet test value) and payment mode.",
        annotations: { readOnlyHint: true },
      },
      safe(() => b.account()),
    );
  }

  server.registerResource("llms.txt", "cusp://llms.txt", { title: "CUSP for agents", description: "What CUSP is and how an agent uses it", mimeType: "text/markdown" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/markdown", text: opts.llmsTxt ?? readFileSync(LLMS_TXT_PATH, "utf8") }],
  }));
  return server;
}

export function buyerFromEnv(env: Record<string, string | undefined> = process.env): CuspBuyer {
  const wallet = env.CUSP_WALLET ? seedFromSecretKey(JSON.parse(readFileSync(env.CUSP_WALLET, "utf8")) as number[]) : undefined;
  return CuspBuyer.fromEnv(env, wallet);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const buyer = buyerFromEnv();
  await createCuspMcpServer({ buyer }).connect(new StdioServerTransport());
  console.error(`[cusp-mcp] ready on stdio against ${buyer.baseUrl} (${buyer.canSpend ? "can pay" : "read-only: set CUSP_API_KEY or CUSP_WALLET to pay"})`);
}
