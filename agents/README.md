# CUSP for agents

How an agent finds and buys inference on CUSP. Every surface here shares one flow, `CuspBuyer` (`src/buyer.ts`):

1. **Quote**: the cheapest live resale listing that covers the tokens wanted.
2. **Buy**: `buy_resale`, priced by the quote.
3. **Open a channel**: with a fresh session key that signs only vouchers.
4. **Call**: through the gateway; each provider receipt is verified on chain before a voucher is signed.
5. **Close**: request the close, then close after the dispute period.

| Surface | File | Entry point |
|---|---|---|
| Solana Agent Kit plugin | `src/agent-kit/plugin.ts` | `createCuspPlugin({ gatewayUrl, maxTokensPerBuy?, maxPricePerM? })` |
| MCP server (stdio) | `src/mcp/server.ts` | `npx tsx src/mcp/server.ts` with `CUSP_RPC`, `CUSP_GATEWAY`, optional `CUSP_WALLET` |
| pay.sh upstream | `src/pay/house-buyer.ts`, `../distribution/pay/cusp-gate.yml` | `pay gate api` in front of the house buyer |
| pay.sh demo | `src/demo/pay-sh.ts` | run by `../scripts/agents-e2e.sh` |

The listing, the agent skill and the Solana MCP source entry live in `../distribution/`; `../public/llms.txt` is served
by the site. The design, evidence and what is not done yet are in `../docs/solana-ai.md`.

## Agent Kit

```ts
import { KeypairWallet, SolanaAgentKit, createVercelAITools } from "solana-agent-kit";
import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {})
  .use(createCuspPlugin({ gatewayUrl: "http://127.0.0.1:18080", maxTokensPerBuy: 100_000n }));

// in code
const r = await agent.methods.cuspBuyInference(agent, {
  modelId: "cusp-stub/llama-3.1-8b-instruct",
  tokens: "5000",
  messages: [{ role: "user", content: "Summarize CUSP." }],
});
// or as LLM tools: CUSP_QUOTE_INFERENCE, CUSP_BUY_INFERENCE, CUSP_CALL_INFERENCE, CUSP_CLOSE_CHANNEL
const tools = createVercelAITools(agent, agent.actions);
```

## MCP

| Variable | Meaning |
|---|---|
| `CUSP_RPC`, `CUSP_GATEWAY` | required |
| `CUSP_WALLET` | keypair file that buys; without it only `cusp_models` and `cusp_quote` are offered |
| `CUSP_SESSION_KEYS` | directory for channel session keys (mode 0600), so a restarted server can keep using its channels |
| `CUSP_MAX_TOKENS_PER_BUY` | per-purchase cap, default 1,000,000 |
| `CUSP_MAX_PRICE_PER_M` | price cap in micro-USDC per 1M tokens |
| `CUSP_PROGRAM_ID` | program id override |

```bash
claude mcp add cusp --env CUSP_RPC=http://127.0.0.1:18899 --env CUSP_GATEWAY=http://127.0.0.1:18080 \
  --env CUSP_WALLET=/path/to/agent.json -- npx tsx /path/to/cusp/agents/src/mcp/server.ts
```

## Test

```bash
npm ci
npm run typecheck
npm test                       # offline: quotes, the plugin on a real SolanaAgentKit, MCP tools in memory
../scripts/agents-e2e.sh       # local stack + localnet tests + pay.sh demo (needs the Solana CLI; pay CLI optional)
```

`test/localnet.test.ts` runs only when `CUSP_STACK_JSON` points at a running local stack's `stack.json`.
