#!/usr/bin/env -S npx tsx
/**
 * CUSP MCP server, local (stdio). The tools are the SDK's MCP core (`@cusp/sdk/mcp`), the same ones the gateway
 * serves at https://api.cusp.fi/mcp; run locally it can also hold a wallet and pay per request with x402:
 *
 *   cusp_models, cusp_endpoints, cusp_quote, cusp_verify_receipt, cusp_receipt, cusp_top_up    always
 *   cusp_chat, cusp_account                                                                   with a key (or a wallet that signs in for one)
 *   cusp_chat_x402                                                                            with CUSP_WALLET: pays from the wallet, no key
 *   cusp_session_chat, cusp_session_status, cusp_session_refund                               with CUSP_WALLET and CUSP_X402_SESSION_MICRO: pays from one deposit
 *
 * and the resource cusp://agents.md (the file the site serves at /agents/developers.md).
 *
 *   CUSP_API_KEY=cusp_sk_… npx tsx agents/src/mcp/server.ts
 *   CUSP_WALLET=~/.config/solana/id.json CUSP_X402_MAX_MICRO=100000 npx tsx agents/src/mcp/server.ts
 *
 * Environment: CUSP_API_URL (default the public gateway), CUSP_API_KEY, CUSP_WALLET (a Solana keypair file: it signs
 * in for a key when there is none, and pays x402 requests from its CUSP USDC or Circle USDC), CUSP_MAX_TOKENS
 * (per-request ceiling, default 2048), CUSP_BUDGET_MICRO (total credit spend cap), CUSP_X402_MAX_MICRO (total
 * cusp_chat_x402 spend cap, default 100000 = 0.1 USDC), CUSP_X402_SCHEME (exact, the default, pays the quoted price; upto
 * pays what the answer cost), CUSP_X402_SESSION_MICRO (the most a session may deposit; unset, there are no session tools),
 * CUSP_X402_STATE (the folder the session is kept in, default ~/.cusp/x402-sessions), CUSP_GATEWAY_KEY (pin the
 * countersigning key).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { handleMcpMessage, type CuspMcpCoreOptions, type McpBuyer, type McpX402Payer, type McpX402Session } from "@cusp/sdk/mcp";
import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";
import type { CuspMeta } from "@cusp/sdk/response";
import type { CheckResult } from "@cusp/sdk/receipt-v1";
import { X402Client } from "@cusp/sdk/x402";
import { X402Session, type X402SessionStore } from "@cusp/sdk/x402-session";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Keypair } from "@solana/web3.js";

import { CuspBuyer } from "../buyer";
import { FileX402SessionStore } from "../pay/session-file";

/** What the tools need from a buyer; CuspBuyer implements it, tests may pass a fake. */
export type BuyerPort = McpBuyer;

export interface CuspMcpOptions {
  buyer: BuyerPort;
  /** Pays per request from a wallet (x402); see `x402PayerFromEnv`. */
  x402?: McpX402Payer;
  /** Pays many requests from one deposit (x402); see `x402SessionFromEnv`. */
  session?: McpX402Session;
  /** Text of the cusp://agents.md resource; default public/agents/developers.md from this repository. */
  agentsMd?: string;
}

const AGENTS_MD_PATH = fileURLToPath(new URL("../../../public/agents/developers.md", import.meta.url));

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
  const core: CuspMcpCoreOptions = { buyer: opts.buyer, x402: opts.x402, session: opts.session, agentsMd };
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

type ChatInput = Parameters<McpX402Payer["chat"]>[0];

const chatRequest = (i: ChatInput, maxTokens: number) => ({
  model: i.model,
  messages: i.messages,
  max_tokens: Math.min(i.maxTokens ?? maxTokens, maxTokens),
  ...(i.temperature !== undefined ? { temperature: i.temperature } : {}),
  ...(i.provider ? { provider: i.provider } : {}),
});

const answerOf = (i: ChatInput, r: { completion: { choices: { message?: { content?: unknown } }[] }; cusp: CuspMeta | null; check: CheckResult }) => ({
  text: r.completion.choices[0]?.message?.content ?? null,
  model: r.cusp?.model ?? i.model,
  fallbackReason: r.cusp?.fallback_reason ?? null,
  provider: r.cusp?.provider ?? null,
  tier: r.cusp?.tier ?? null,
  requestId: r.cusp?.requestId ?? null,
  costMicro: r.cusp?.costMicro ?? null,
  receiptOk: r.check.ok,
  failedChecks: r.check.checks.filter((c) => !c.ok).map((c) => c.name),
});

/** Each deposit of a session: a tenth of a USDC, so little sits in the channel at once. */
const SESSION_DEPOSIT_MICRO = 100_000n;

/** With CUSP_WALLET and CUSP_X402_SESSION_MICRO: one payment channel for many requests, never funded above that. */
export function x402SessionFromEnv(env: Record<string, string | undefined> = process.env, over: { fetch?: typeof fetch; store?: X402SessionStore } = {}): McpX402Session | undefined {
  if (!env.CUSP_WALLET || !env.CUSP_X402_SESSION_MICRO) return undefined;
  if (!/^[1-9]\d*$/.test(env.CUSP_X402_SESSION_MICRO)) throw new Error("CUSP_X402_SESSION_MICRO must be a whole number of micro-USDC");
  const cap = BigInt(env.CUSP_X402_SESSION_MICRO);
  const maxTokens = env.CUSP_MAX_TOKENS ? Number(env.CUSP_MAX_TOKENS) : 2048;
  const payer = readKeypair(env.CUSP_WALLET);
  const session = new X402Session({
    payer,
    baseUrl: env.CUSP_API_URL,
    depositMicro: cap < SESSION_DEPOSIT_MICRO ? cap : SESSION_DEPOSIT_MICRO,
    maxEscrowMicro: cap,
    store: over.store ?? new FileX402SessionStore(payer.publicKey.toBase58(), env.CUSP_X402_STATE),
    ...(over.fetch ? { fetch: over.fetch } : {}),
  });
  return {
    async chat(i) {
      const r = await session.chat(chatRequest(i, maxTokens));
      return { ...answerOf(i, r), chargedMicro: r.chargedMicro, sessionSpentMicro: r.spentMicro, sessionDepositMicro: r.depositMicro, channel: r.channel, asset: r.asset, depositTransaction: r.transaction };
    },
    async status() {
      const s = await session.current();
      if (!s || s.status === "closed") return { status: "none", capMicro: cap.toString() };
      return { status: s.status, reason: s.reason, channel: s.channel, asset: s.terms.asset, requests: s.requests, depositMicro: s.depositMicro, chargedMicro: s.chargedMicro, unusedMicro: (BigInt(s.depositMicro) - BigInt(s.chargedMicro)).toString(), capMicro: cap.toString() };
    },
    refund: () => session.refund(),
  };
}

/** With CUSP_WALLET: an x402 payer with a hard total cap (CUSP_X402_MAX_MICRO, default 0.1 USDC). */
export function x402PayerFromEnv(env: Record<string, string | undefined> = process.env): McpX402Payer | undefined {
  if (!env.CUSP_WALLET) return undefined;
  const maxTokens = env.CUSP_MAX_TOKENS ? Number(env.CUSP_MAX_TOKENS) : 2048;
  const scheme = env.CUSP_X402_SCHEME ?? "exact";
  if (scheme !== "exact" && scheme !== "upto") throw new Error(`CUSP_X402_SCHEME must be exact or upto, not ${scheme}`);
  const client = new X402Client({ payer: readKeypair(env.CUSP_WALLET), baseUrl: env.CUSP_API_URL, maxTotalMicro: BigInt(env.CUSP_X402_MAX_MICRO ?? "100000"), scheme });
  return {
    async chat(i) {
      const r = await client.chat(chatRequest(i, maxTokens));
      return {
        ...answerOf(i, r),
        paidMicro: r.paidMicro,
        asset: r.asset,
        paymentTransaction: r.payment?.transaction || null,
        x402SpentMicro: r.spentMicro,
        x402RemainingMicro: client.remainingMicro.toString(),
      };
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const buyer = buyerFromEnv();
  const x402 = x402PayerFromEnv();
  const session = x402SessionFromEnv();
  await createCuspMcpServer({ buyer, x402, session }).connect(new StdioServerTransport());
  const can = [buyer.canSpend ? "credits" : null, x402 ? "x402 from the wallet" : null, session ? "an x402 session" : null].filter(Boolean).join(" and ");
  console.error(`[cusp-mcp] ready on stdio against ${buyer.baseUrl} (${can ? `pays with ${can}` : "read-only: set CUSP_API_KEY or CUSP_WALLET to pay"})`);
}
