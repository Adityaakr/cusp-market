/**
 * CUSP plugin for Solana Agent Kit (github.com/sendaifun/solana-agent-kit, v2 plugin API, checked against 2.0.10).
 *
 *   import { SolanaAgentKit, KeypairWallet } from "solana-agent-kit";
 *   import { createCuspPlugin } from "@cusp/agents/agent-kit";
 *
 *   const agent = new SolanaAgentKit(new KeypairWallet(kp, rpcUrl), rpcUrl, {}).use(createCuspPlugin());
 *   const r = await agent.methods.cuspChat(agent, { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }] });
 *
 * Actions (LLM tools through createVercelAITools / createLangchainTools / createOpenAITools or the MCP adapter):
 *   CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT, CUSP_GET_RECEIPT.
 *
 * With no API key, the agent's own wallet signs in to the gateway (a signed message, no transaction) and gets a key
 * with starter test credits. Nothing here sends a transaction or moves the wallet's funds.
 */
import type { Action, Plugin, SolanaAgentKit } from "solana-agent-kit";
import { z } from "zod";

import { CuspBuyer, type CuspBuyerOptions } from "../buyer";

export interface CuspPluginOptions extends Omit<CuspBuyerOptions, "wallet"> {}

const message = z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string() });
const modelsSchema = z.object({});
const providersSchema = z.object({ model: z.string().describe("CUSP model id, e.g. qwen/qwen3-8b") });
const chatSchema = z.object({
  model: z.string().describe("CUSP model id from CUSP_LIST_MODELS"),
  messages: z.array(message).min(1),
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  sort: z.enum(["price", "throughput", "latency"]).optional().describe("how to choose the provider"),
  only: z.array(z.string()).optional().describe("only these providers (names or authorities)"),
  minTier: z.enum(["signed", "metered", "audited", "re-executed", "upstream-attested"]).optional(),
});
const receiptSchema = z.object({ requestId: z.string() });

export type CuspChatInput = z.input<typeof chatSchema>;

export function createCuspPlugin(opts: CuspPluginOptions = {}) {
  const buyers = new WeakMap<SolanaAgentKit, CuspBuyer>();
  const buyerOf = (agent: SolanaAgentKit): CuspBuyer => {
    let b = buyers.get(agent);
    if (!b) {
      const w = agent.wallet as { publicKey: { toBase58(): string }; signMessage?: (m: Uint8Array) => Promise<Uint8Array> };
      const wallet = w.signMessage ? { publicKey: w.publicKey.toBase58(), signMessage: (m: Uint8Array) => w.signMessage!(m) } : undefined;
      b = new CuspBuyer({ ...opts, wallet });
      buyers.set(agent, b);
    }
    return b;
  };

  const run = {
    models: (agent: SolanaAgentKit) => buyerOf(agent).models(),
    providers: (agent: SolanaAgentKit, i: z.output<typeof providersSchema>) => buyerOf(agent).endpoints(i.model),
    chat: (agent: SolanaAgentKit, i: z.output<typeof chatSchema>) =>
      buyerOf(agent).chat({
        model: i.model,
        messages: i.messages,
        maxTokens: i.maxTokens,
        temperature: i.temperature,
        provider: i.sort || i.only || i.minTier ? { sort: i.sort, only: i.only, min_tier: i.minTier } : undefined,
      }),
    receipt: (agent: SolanaAgentKit, i: z.output<typeof receiptSchema>) => buyerOf(agent).generation(i.requestId),
  };

  const methods = {
    cuspModels: (agent: SolanaAgentKit) => run.models(agent),
    cuspProviders: (agent: SolanaAgentKit, input: z.input<typeof providersSchema>) => run.providers(agent, providersSchema.parse(input)),
    cuspChat: (agent: SolanaAgentKit, input: CuspChatInput) => run.chat(agent, chatSchema.parse(input)),
    cuspReceipt: (agent: SolanaAgentKit, input: z.input<typeof receiptSchema>) => run.receipt(agent, receiptSchema.parse(input)),
    cuspAccount: (agent: SolanaAgentKit) => buyerOf(agent).account(),
  };

  const actions: Action[] = [
    {
      name: "CUSP_LIST_MODELS",
      similes: ["list CUSP models", "which LLMs can I use on CUSP", "cheapest open model inference"],
      description: "List the open-weight LLMs on CUSP, an open marketplace for AI inference, with the cheapest live price (USDC per 1M tokens), endpoint count and verification tiers. Read-only.",
      examples: [[{ input: {}, output: { status: "success", models: [{ id: "qwen/qwen3-8b", endpoints: 2, price: { prompt: "0.0412", completion: "0.1236" } }] }, explanation: "Two providers serve Qwen3 8B" }]],
      schema: modelsSchema,
      handler: async (agent) => ({ status: "success", models: await run.models(agent) }),
    },
    {
      name: "CUSP_LIST_PROVIDERS",
      similes: ["who serves this model", "compare inference providers", "fastest provider for a model"],
      description: "List every provider endpoint for a CUSP model with price, quantization, verification tier, reputation score, time to first token and throughput. Read-only.",
      examples: [[{ input: { model: "qwen/qwen3-8b" }, output: { status: "success", endpoints: [{ name: "cusp-house", tier: "signed", scoreBps: 9100 }] }, explanation: "One endpoint listed" }]],
      schema: providersSchema,
      handler: async (agent, input) => ({ status: "success", endpoints: await run.providers(agent, input as z.output<typeof providersSchema>) }),
    },
    {
      name: "CUSP_CHAT",
      similes: ["ask an open model", "run a prompt on CUSP", "chat completion with a receipt", "verifiable LLM call"],
      description:
        "Run one chat completion on CUSP and check its receipt: the provider's signature over this exact request and answer and the gateway's countersignature over the cost. Returns text, provider, model manifest, tier, cost (micro-USDC, devnet test value) and receiptOk. Spends test credits.",
      examples: [
        [
          {
            input: { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "Name one prime." }], maxTokens: 64 },
            output: { status: "success", text: "7", tier: "signed", costMicro: "12", receiptOk: true },
            explanation: "A checked answer from the cheapest provider",
          },
        ],
      ],
      schema: chatSchema,
      handler: async (agent, input) => ({ status: "success", ...(await run.chat(agent, input as z.output<typeof chatSchema>)) }),
    },
    {
      name: "CUSP_GET_RECEIPT",
      similes: ["show the receipt", "which model served my request", "check a CUSP request"],
      description: "Fetch a past CUSP request's signed receipt and countersignature by requestId, with the anchor proof and audit once available. Read-only.",
      examples: [[{ input: { requestId: "01JX…" }, output: { status: "success", generation: { tier: "signed" } }, explanation: "The stored receipt" }]],
      schema: receiptSchema,
      handler: async (agent, input) => ({ status: "success", generation: await run.receipt(agent, input as z.output<typeof receiptSchema>) }),
    },
  ];

  return {
    name: "cusp",
    methods,
    actions,
    initialize(_agent: SolanaAgentKit) {
      // Buyers are built lazily per agent from its wallet.
    },
  } satisfies Plugin;
}
