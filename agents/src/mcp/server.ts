#!/usr/bin/env -S npx tsx
/**
 * CUSP MCP server: lets any MCP client (Claude Code, Codex, Cursor, pay's own MCP host) discover and buy inference
 * on CUSP. Tools:
 *
 *   cusp_models          models on CUSP with the cheapest live price                 read-only
 *   cusp_quote           cheapest listing that covers N tokens of a model             read-only
 *   cusp_buy_inference   quote -> buy claims -> open channel -> verified call         spends USDC (with a wallet)
 *   cusp_chat            another call on a channel this server opened                 spends claims already bought
 *   cusp_close           request close (and with finalize, close) a channel
 *
 * and the resource cusp://llms.txt (the same file the site serves at /llms.txt).
 *
 *   CUSP_RPC=http://127.0.0.1:18899 CUSP_GATEWAY=http://127.0.0.1:18080 CUSP_WALLET=./agent.json \
 *     npx tsx agents/src/mcp/server.ts
 *
 * Environment: CUSP_RPC (required), CUSP_GATEWAY (required), CUSP_WALLET (keypair file; without it only the read-only
 * tools are offered), CUSP_PROGRAM_ID, CUSP_SESSION_KEYS (directory for channel session keys; default in memory),
 * CUSP_MAX_TOKENS_PER_BUY (default 1,000,000), CUSP_MAX_PRICE_PER_M (micro-USDC per 1M tokens; default none).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Connection, createCuspClient, Keypair, keypairWallet, PublicKey } from "@cusp/sdk";
import { loadKeypair } from "@cusp/sdk/node";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { callJson, CuspBuyer, memoryKeyStore, type SessionKeyStore } from "../buyer";
import { quoteJson } from "../quote";

/** What the tools need from a buyer; CuspBuyer implements it, tests pass a fake. */
export type BuyerPort = Pick<CuspBuyer, "models" | "quote" | "buyInference" | "call" | "close">;

export interface CuspMcpOptions {
  buyer: BuyerPort;
  /** Offer the tools that spend (buy, chat, close). False when no wallet is configured. */
  canSpend: boolean;
  maxTokensPerBuy: bigint;
  maxPricePerM?: bigint;
  llmsTxt?: string;
}

const LLMS_TXT_PATH = fileURLToPath(new URL("../../../public/llms.txt", import.meta.url));
const message = z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string() });
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: (e as Error).message }] });

export function createCuspMcpServer(opts: CuspMcpOptions): McpServer {
  const server = new McpServer({ name: "cusp", version: "0.1.0" });
  const cap = (asked?: string) => {
    const a = asked === undefined ? undefined : BigInt(asked);
    return opts.maxPricePerM === undefined ? a : a === undefined || a > opts.maxPricePerM ? opts.maxPricePerM : a;
  };

  server.registerTool(
    "cusp_models",
    {
      title: "CUSP models",
      description: "List the LLMs on CUSP (the forward market for inference on Solana) with the cheapest live resale price per 1M tokens and the tokens listed.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return json(await opts.buyer.models());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "cusp_quote",
    {
      title: "Quote CUSP inference",
      description: "Quote N tokens of inference on a CUSP model: the cheapest live listing that covers them, its price (micro-USDC per 1M tokens), cost, provider and CUSP Score. Spends nothing.",
      inputSchema: {
        modelId: z.string(),
        tokens: z.string().regex(/^\d+$/).describe("tokens wanted, prompt plus completion"),
        maxPricePerM: z.string().regex(/^\d+$/).optional().describe("micro-USDC per 1M tokens"),
        minScoreBps: z.number().int().min(0).max(10_000).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (i) => {
      try {
        const r = await opts.buyer.quote({ modelId: i.modelId, tokens: BigInt(i.tokens), maxPricePerM: cap(i.maxPricePerM), minScoreBps: i.minScoreBps });
        return json(r.ok ? { ok: true, quote: quoteJson(r.quote), alternatives: r.alternatives.map(quoteJson) } : { ok: false, reason: r.reason, alternatives: r.alternatives.map(quoteJson) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  if (!opts.canSpend) return withLlms(server, opts);

  server.registerTool(
    "cusp_buy_inference",
    {
      title: "Buy inference on CUSP",
      description:
        "Buy claims for N tokens of a CUSP model with the configured wallet's USDC, open a payment channel with a fresh session key, and run one chat completion through the CUSP gateway. The provider's signed receipt is verified on chain before a voucher is signed. Spends the quoted cost in USDC.",
      inputSchema: {
        modelId: z.string(),
        tokens: z.string().regex(/^\d+$/),
        messages: z.array(message).min(1),
        maxTokens: z.number().int().positive().optional(),
        maxPricePerM: z.string().regex(/^\d+$/).optional(),
        minScoreBps: z.number().int().min(0).max(10_000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (i) => {
      try {
        const tokens = BigInt(i.tokens);
        if (tokens > opts.maxTokensPerBuy) throw new Error(`asked for ${tokens} tokens; this server may buy at most ${opts.maxTokensPerBuy} per purchase (CUSP_MAX_TOKENS_PER_BUY)`);
        return json(await opts.buyer.buyInference({ modelId: i.modelId, tokens, messages: i.messages, maxTokens: i.maxTokens, maxPricePerM: cap(i.maxPricePerM), minScoreBps: i.minScoreBps }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "cusp_chat",
    {
      title: "Call CUSP inference",
      description: "Run a chat completion on CUSP from a channel this server already opened; nothing new is bought. Returns the text, tokens owed so far and the receipt checks.",
      inputSchema: {
        model: z.string(),
        messages: z.array(message).min(1),
        maxTokens: z.number().int().positive().optional(),
        channel: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (i) => {
      try {
        return json(callJson(await opts.buyer.call(i)));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "cusp_close",
    {
      title: "Close a CUSP channel",
      description: "Request the close of this wallet's channel on a block; with finalize, close it once the dispute period is over so unserved claims return to the wallet.",
      inputSchema: { block: z.string(), finalize: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (i) => {
      try {
        return json(await opts.buyer.close(i.block, { finalize: i.finalize }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  return withLlms(server, opts);
}

function withLlms(server: McpServer, opts: CuspMcpOptions): McpServer {
  server.registerResource("llms.txt", "cusp://llms.txt", { title: "CUSP for agents", description: "What CUSP is and how an agent buys inference on it", mimeType: "text/markdown" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/markdown", text: opts.llmsTxt ?? readFileSync(LLMS_TXT_PATH, "utf8") }],
  }));
  return server;
}

/** Session keys kept as keypair files (mode 0600) in a directory, one per channel. */
export function fileKeyStore(dir: string): SessionKeyStore {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = (c: string) => join(dir, `${new PublicKey(c).toBase58()}.json`);
  return {
    get: (c) => {
      try {
        return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path(c), "utf8")) as number[]));
      } catch {
        return undefined;
      }
    },
    set: (c, kp) => writeFileSync(path(c), JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 }),
  };
}

export function buyerFromEnv(env = process.env): { buyer: CuspBuyer; canSpend: boolean } {
  const rpc = env.CUSP_RPC;
  const gatewayUrl = env.CUSP_GATEWAY;
  if (!rpc || !gatewayUrl) throw new Error("set CUSP_RPC and CUSP_GATEWAY");
  const wallet = env.CUSP_WALLET ? loadKeypair(env.CUSP_WALLET) : null;
  const connection = new Connection(rpc, "confirmed");
  const programId = env.CUSP_PROGRAM_ID ? new PublicKey(env.CUSP_PROGRAM_ID) : undefined;
  // Without a wallet the client only reads; the throwaway key is never asked to sign (the spending tools are not offered).
  const client = createCuspClient({ connection, programId, wallet: keypairWallet(wallet ?? Keypair.generate()) });
  const sessionKeys = env.CUSP_SESSION_KEYS ? fileKeyStore(env.CUSP_SESSION_KEYS) : memoryKeyStore();
  return { buyer: new CuspBuyer({ client, gatewayUrl, sessionKeys }), canSpend: wallet !== null };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { buyer, canSpend } = buyerFromEnv();
  const server = createCuspMcpServer({
    buyer,
    canSpend,
    maxTokensPerBuy: BigInt(process.env.CUSP_MAX_TOKENS_PER_BUY ?? "1000000"),
    maxPricePerM: process.env.CUSP_MAX_PRICE_PER_M ? BigInt(process.env.CUSP_MAX_PRICE_PER_M) : undefined,
  });
  await server.connect(new StdioServerTransport());
  console.error(`[cusp-mcp] ready on stdio (${canSpend ? `wallet ${buyer.owner.toBase58()}` : "read-only: set CUSP_WALLET to buy"})`);
}
