#!/usr/bin/env -S npx tsx
/**
 * CUSP MCP server, local (stdio). The tools are the SDK's MCP core (`@cusp/sdk/mcp`), the same ones the gateway
 * serves at https://api.cusp.fi/mcp; run locally it can also hold a wallet and pay per request with x402:
 *
 *   cusp_models, cusp_endpoints, cusp_quote, cusp_verify_receipt, cusp_receipt, cusp_top_up    always
 *   cusp_chat, cusp_account                                                                   with a key (or a wallet that signs in for one)
 *   cusp_chat_x402                                                                            with CUSP_WALLET: pays from the wallet, no key
 *
 * and the resource cusp://agents.md (the file the site serves at /cusp-agents/developers.md).
 *
 *   CUSP_API_KEY=cusp_sk_… npx tsx agents/src/mcp/server.ts
 *   CUSP_WALLET=~/.config/solana/id.json CUSP_X402_MAX_MICRO=100000 npx tsx agents/src/mcp/server.ts
 *
 * Environment: CUSP_API_URL (default the public gateway), CUSP_API_KEY, CUSP_WALLET (a Solana keypair file: it signs
 * in for a key when there is none, and pays x402 requests from its CUSP USDC or Circle USDC), CUSP_MAX_TOKENS
 * (per-request ceiling, default 2048), CUSP_BUDGET_MICRO (total credit spend cap), CUSP_X402_MAX_MICRO (total x402
 * spend cap, default 100000 = 0.1 USDC), CUSP_GATEWAY_KEY (pin the countersigning key).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { handleMcpMessage, type CuspMcpCoreOptions, type McpBuyer, type McpX402Payer } from "@cusp/sdk/mcp";
import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";
import { X402Client } from "@cusp/sdk/x402";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Keypair } from "@solana/web3.js";

import { CuspBuyer } from "../buyer";

/** What the tools need from a buyer; CuspBuyer implements it, tests may pass a fake. */
export type BuyerPort = McpBuyer;

export interface CuspMcpOptions {
  buyer: BuyerPort;
  /** Pays per request from a wallet (x402); see `x402PayerFromEnv`. */
  x402?: McpX402Payer;
  /** Text of the cusp://agents.md resource; default public/cusp-agents/developers.md from this repository. */
  agentsMd?: string;
}

const AGENTS_MD_PATH = fileURLToPath(new URL("../../../public/cusp-agents/developers.md", import.meta.url));

/** An MCP server over any MCP SDK transport (stdio, in-memory), answering with the shared core. */
export function createCuspMcpServer(opts: CuspMcpOptions) {
  let agentsMd = opts.agentsMd;
  if (agentsMd === undefined) {
    try {
      agentsMd = readFileSync(AGENTS_MD_PATH, "utf8");
    } catch {
      agentsMd = undefined;
    }
  }
  const core: CuspMcpCoreOptions = { buyer: opts.buyer, x402: opts.x402, agentsMd };
  return {
    core,
    async connect(transport: Transport): Promise<void> {
      transport.onmessage = (msg: JSONRPCMessage) => {
        void handleMcpMessage(core, msg).then((res) => (res ? transport.send(res as JSONRPCMessage) : undefined));
      };
      await transport.start();
    },
  };
}

export function buyerFromEnv(env: Record<string, string | undefined> = process.env): CuspBuyer {
  const wallet = env.CUSP_WALLET ? seedFromSecretKey(readKeypair(env.CUSP_WALLET).secretKey) : undefined;
  return CuspBuyer.fromEnv(env, wallet);
}

function readKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path.replace(/^~(?=\/)/, process.env.HOME ?? "~"), "utf8")) as number[]));
}

/** With CUSP_WALLET: an x402 payer with a hard total cap (CUSP_X402_MAX_MICRO, default 0.1 USDC). */
export function x402PayerFromEnv(env: Record<string, string | undefined> = process.env): McpX402Payer | undefined {
  if (!env.CUSP_WALLET) return undefined;
  const maxTokens = env.CUSP_MAX_TOKENS ? Number(env.CUSP_MAX_TOKENS) : 2048;
  const client = new X402Client({ payer: readKeypair(env.CUSP_WALLET), baseUrl: env.CUSP_API_URL, maxTotalMicro: BigInt(env.CUSP_X402_MAX_MICRO ?? "100000") });
  return {
    async chat(i) {
      const r = await client.chat({
        model: i.model,
        messages: i.messages,
        max_tokens: Math.min(i.maxTokens ?? maxTokens, maxTokens),
        ...(i.temperature !== undefined ? { temperature: i.temperature } : {}),
        ...(i.provider ? { provider: i.provider } : {}),
      });
      const m = r.completion.choices[0]?.message;
      return {
        text: m?.content ?? null,
        model: r.cusp?.model ?? i.model,
        fallbackReason: r.cusp?.fallback_reason ?? null,
        provider: r.cusp?.provider ?? null,
        tier: r.cusp?.tier ?? null,
        requestId: r.cusp?.requestId ?? null,
        costMicro: r.cusp?.costMicro ?? null,
        paidMicro: r.paidMicro,
        asset: r.asset,
        paymentTransaction: r.payment?.transaction ?? null,
        receiptOk: r.check.ok,
        failedChecks: r.check.checks.filter((c) => !c.ok).map((c) => c.name),
        x402SpentMicro: r.spentMicro,
        x402RemainingMicro: client.remainingMicro.toString(),
      };
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const buyer = buyerFromEnv();
  const x402 = x402PayerFromEnv();
  await createCuspMcpServer({ buyer, x402 }).connect(new StdioServerTransport());
  const can = [buyer.canSpend ? "credits" : null, x402 ? "x402 from the wallet" : null].filter(Boolean).join(" and ");
  console.error(`[cusp-mcp] ready on stdio against ${buyer.baseUrl} (${can ? `pays with ${can}` : "read-only: set CUSP_API_KEY or CUSP_WALLET to pay"})`);
}
