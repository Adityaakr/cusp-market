/**
 * CUSP plugin for Solana Agent Kit (github.com/sendaifun/solana-agent-kit, v2 plugin API, checked against 2.0.10).
 *
 *   import { SolanaAgentKit, KeypairWallet } from "solana-agent-kit";
 *   import { createCuspPlugin } from "@cusp/agents/agent-kit";
 *
 *   const agent = new SolanaAgentKit(new KeypairWallet(kp, rpcUrl), rpcUrl, {})
 *     .use(createCuspPlugin({ gatewayUrl: "http://127.0.0.1:18080" }));
 *   await agent.methods.cuspBuyInference(agent, { modelId, tokens: 2_000n, messages: [...] });
 *
 * Actions (for LLM tool use through createVercelAITools / createLangchainTools / createOpenAITools or the MCP adapter):
 *   CUSP_QUOTE_INFERENCE, CUSP_BUY_INFERENCE, CUSP_CALL_INFERENCE, CUSP_CLOSE_CHANNEL.
 *
 * The agent's own wallet buys claims and opens channels; each channel gets a fresh session key that only signs
 * vouchers. Nothing here moves funds except buy_resale (priced by the quote) and the channel deposit of those claims.
 */
import { Connection, createCuspClient, PublicKey } from "@cusp/sdk";
import type { Action, Plugin, SolanaAgentKit } from "solana-agent-kit";
import { z } from "zod";

import { callJson, CuspBuyer, memoryKeyStore, openJson, type SessionKeyStore } from "../buyer";
import { quoteJson } from "../quote";

export interface CuspPluginOptions {
  /** CUSP gateway origin, e.g. http://127.0.0.1:18080 on the local stack. */
  gatewayUrl: string;
  /** CUSP program id; defaults to the SDK's id for the cluster. */
  programId?: string;
  /** Hard ceiling for any purchase this plugin makes, in micro-USDC per 1M tokens. */
  maxPricePerM?: bigint;
  /** Hard ceiling on tokens bought per purchase. */
  maxTokensPerBuy?: bigint;
  sessionKeys?: SessionKeyStore;
}

const message = z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string() });
const tokens = z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).transform((v) => BigInt(v));
const price = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));

const quoteSchema = z.object({
  modelId: z.string().describe("CUSP model id, e.g. cusp-stub/llama-3.1-8b-instruct"),
  tokens: tokens.describe("tokens of inference wanted (prompt + completion)"),
  maxPricePerM: price.optional().describe("refuse listings above this price, micro-USDC per 1M tokens"),
  minScoreBps: z.number().int().min(0).max(10_000).optional().describe("refuse providers below this CUSP Score (bps)"),
});
const buySchema = quoteSchema.extend({
  messages: z.array(message).min(1),
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
});
const callSchema = z.object({
  model: z.string(),
  messages: z.array(message).min(1),
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  channel: z.string().optional().describe("pin one of the agent's channels; default: the one with most claims left"),
});
const closeSchema = z.object({
  block: z.string().describe("block address of the channel to close"),
  finalize: z.boolean().optional().describe("also close the channel if the dispute period is over"),
});

export type CuspQuoteInput = z.input<typeof quoteSchema>;
export type CuspBuyInput = z.input<typeof buySchema>;
export type CuspCallInput = z.input<typeof callSchema>;
export type CuspCloseInput = z.input<typeof closeSchema>;

export function createCuspPlugin(opts: CuspPluginOptions) {
  const buyers = new WeakMap<SolanaAgentKit, CuspBuyer>();
  const keys = opts.sessionKeys ?? memoryKeyStore();

  const buyerOf = (agent: SolanaAgentKit): CuspBuyer => {
    let b = buyers.get(agent);
    if (!b) {
      // Agent Kit's BaseWallet signs exactly like the SDK's CuspWallet (publicKey, signTransaction, signAllTransactions).
      // Agent Kit opens its Connection at the default (finalized) commitment, which lags the channel the agent just
      // opened by several seconds; CUSP reads at confirmed, like the gateway.
      const connection = new Connection(agent.connection.rpcEndpoint, "confirmed");
      const client = createCuspClient({ connection, wallet: agent.wallet, programId: opts.programId ? new PublicKey(opts.programId) : undefined });
      b = new CuspBuyer({ client, gatewayUrl: opts.gatewayUrl, sessionKeys: keys });
      buyers.set(agent, b);
    }
    return b;
  };

  const limits = (input: { tokens: bigint; maxPricePerM?: bigint }) => {
    if (opts.maxTokensPerBuy !== undefined && input.tokens > opts.maxTokensPerBuy) throw new Error(`asked for ${input.tokens} tokens; this agent may buy at most ${opts.maxTokensPerBuy} per purchase`);
    const cap = opts.maxPricePerM;
    const asked = input.maxPricePerM;
    return cap === undefined ? asked : asked === undefined || asked > cap ? cap : asked;
  };

  // Each step takes already-validated input: Agent Kit's executeAction parses with the action schema before calling
  // the handler, and the public methods below parse raw input themselves.
  const run = {
    quote: async (agent: SolanaAgentKit, i: z.output<typeof quoteSchema>) => {
      const r = await buyerOf(agent).quote({ ...i, maxPricePerM: limits(i) });
      return r.ok ? { ok: true as const, quote: quoteJson(r.quote), alternatives: r.alternatives.map(quoteJson) } : { ok: false as const, reason: r.reason, alternatives: r.alternatives.map(quoteJson) };
    },
    buy: async (agent: SolanaAgentKit, i: z.output<typeof buySchema>) => buyerOf(agent).buyInference({ ...i, maxPricePerM: limits(i) }),
    call: async (agent: SolanaAgentKit, i: z.output<typeof callSchema>) => callJson(await buyerOf(agent).call(i)),
    close: async (agent: SolanaAgentKit, i: z.output<typeof closeSchema>) => buyerOf(agent).close(i.block, { finalize: i.finalize }),
  };

  const methods = {
    async cuspModels(agent: SolanaAgentKit) {
      return buyerOf(agent).models();
    },
    async cuspQuote(agent: SolanaAgentKit, input: CuspQuoteInput) {
      return run.quote(agent, quoteSchema.parse(input));
    },
    async cuspBuyInference(agent: SolanaAgentKit, input: CuspBuyInput) {
      return run.buy(agent, buySchema.parse(input));
    },
    async cuspOpenChannel(agent: SolanaAgentKit, input: { block: string; amount: bigint | string | number }) {
      return openJson(await buyerOf(agent).open(input.block, BigInt(input.amount)));
    },
    async cuspCall(agent: SolanaAgentKit, input: CuspCallInput) {
      return run.call(agent, callSchema.parse(input));
    },
    async cuspClose(agent: SolanaAgentKit, input: CuspCloseInput) {
      return run.close(agent, closeSchema.parse(input));
    },
  };

  const actions: Action[] = [
    {
      name: "CUSP_QUOTE_INFERENCE",
      similes: ["quote inference price", "how much does inference cost on CUSP", "find cheapest inference", "price LLM tokens on Solana"],
      description:
        "Quote buying LLM inference on CUSP, the forward market for inference on Solana: finds the cheapest live resale listing of claims for a model that covers the requested tokens, and returns price (micro-USDC per 1M tokens), cost, provider and CUSP Score. Read-only; spends nothing.",
      examples: [
        [
          {
            input: { modelId: "cusp-stub/llama-3.1-8b-instruct", tokens: "2000" },
            output: { status: "success", ok: true, quote: { pricePerM: "330000", qty: "2000", cost: "660", costUsd: "0.000660", providerName: "Atlas Compute" } },
            explanation: "2,000 tokens at $0.33 per 1M cost 660 micro-USDC",
          },
        ],
      ],
      schema: quoteSchema,
      handler: async (agent, input) => run.quote(agent, input as z.output<typeof quoteSchema>),
    },
    {
      name: "CUSP_BUY_INFERENCE",
      similes: ["buy inference on CUSP", "pay for an LLM call with USDC", "run a prompt on CUSP", "buy LLM tokens on Solana"],
      description:
        "Buy inference on CUSP and run one chat completion: quote the cheapest listing, buy the claims with the agent's USDC (buy_resale), open a payment channel with a fresh session key, call the CUSP gateway (OpenAI-compatible) and verify the provider's signed receipt against the chain before signing a voucher. Spends USDC: the quoted cost. The channel stays open for more calls; close it with CUSP_CLOSE_CHANNEL.",
      examples: [
        [
          {
            input: { modelId: "cusp-stub/llama-3.1-8b-instruct", tokens: "2000", messages: [{ role: "user", content: "Summarize CUSP in one line." }], maxTokens: 128 },
            output: { status: "success", channel: "…", call: { text: "[stub] …", receiptVerified: true, owed: "143" } },
            explanation: "Bought 2,000 tokens of claims, opened a channel and ran one verified call that used 143 tokens",
          },
        ],
      ],
      schema: buySchema,
      handler: async (agent, input) => run.buy(agent, input as z.output<typeof buySchema>),
    },
    {
      name: "CUSP_CALL_INFERENCE",
      similes: ["call CUSP model", "chat with CUSP", "use my CUSP channel"],
      description:
        "Run a chat completion on CUSP from a channel this agent already opened (no new purchase). The provider's receipt is verified on chain before the voucher for the metered tokens is signed.",
      examples: [
        [
          {
            input: { model: "cusp-stub/llama-3.1-8b-instruct", messages: [{ role: "user", content: "Another question" }] },
            output: { status: "success", text: "[stub] …", owed: "301", receiptVerified: true },
            explanation: "A second call on the same channel; owed is cumulative",
          },
        ],
      ],
      schema: callSchema,
      handler: async (agent, input) => run.call(agent, input as z.output<typeof callSchema>),
    },
    {
      name: "CUSP_CLOSE_CHANNEL",
      similes: ["close CUSP channel", "stop paying for inference", "get unused CUSP claims back"],
      description:
        "Close the agent's CUSP channel on a block: hands the gateway the latest vouchers, requests the close, and with finalize closes it once the block's dispute period is over so unserved claims return to the agent's wallet.",
      examples: [
        [
          {
            input: { block: "B3wq…", finalize: false },
            output: { status: "success", state: "close-requested", closableAt: 1797104283 },
            explanation: "Close requested; call again with finalize after closableAt",
          },
        ],
      ],
      schema: closeSchema,
      handler: async (agent, input) => run.close(agent, input as z.output<typeof closeSchema>),
    },
  ];

  const plugin = {
    name: "cusp",
    methods,
    actions,
    initialize(_agent: SolanaAgentKit) {
      // Clients are built lazily per agent, from the agent's own connection and wallet.
    },
  } satisfies Plugin;
  return plugin;
}
