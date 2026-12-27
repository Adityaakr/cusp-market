# CUSP for agents

How an agent finds, pays for and checks inference on CUSP, the open marketplace for AI inference. Every surface here
shares one flow, `CuspBuyer` (`@cusp/sdk/buyer`, re-exported from `src/buyer.ts`), built on `@cusp/sdk/api`, and one
set of MCP tools, `@cusp/sdk/mcp`, which the gateway also serves at `https://api.cusp.fi/mcp`. The public guide an
agent follows is `../public/agents/developers.md` (https://cusp.fi/agents/developers.md); the hub is https://cusp.fi/agents (machine entry https://cusp.fi/agents.md).

1. **Find**: `models()` and `endpoints(model)`: price split, quantization, tier, score and speed per provider.
2. **Pay and call**: `chat()` through the gateway with an API key, or with a wallet that signs in for one (a signed
   message, no transaction; starter test credits).
3. **Check**: each answer's provider receipt and gateway countersignature are checked against the request sent and
   the bytes received. `receiptOk` and `failedChecks` say how it went.
4. **Look up**: `generation(requestId)` returns any past request's receipt, and later its anchor proof and audit.

Spend limits are enforced before a request is sent: `maxTokensPerRequest` (default 2048) and `budgetMicro`. The key's
own rules (caps, allowed models, price limit) are enforced by the gateway before any money is held; `budget()` and the
`cusp_budget` tool read them with what is left, and every answer carries `cusp-budget-left-micro` and
`cusp-receipt-url`. The agent quickstart: `../public/agents/quickstart.md` (https://cusp.fi/agents/quickstart.md).

| Surface | File | Entry point |
|---|---|---|
| MCP server (remote) | `../api/src/mcp.ts` over `../sdk/src/mcp.ts` | `https://api.cusp.fi/mcp`, streamable HTTP, `Authorization: Bearer cusp_sk_...` |
| MCP server (stdio) | `src/mcp/server.ts` | `npx tsx src/mcp/server.ts` with `CUSP_API_KEY` and/or `CUSP_WALLET` |
| x402 reference agent | `examples/x402-agent.ts` over `../sdk/src/x402.ts` | `CUSP_WALLET=... npx tsx examples/x402-agent.ts --max-usdc 0.01 "question"` |
| x402 session agent | `examples/x402-session.ts` over `../sdk/src/x402-session.ts` | `CUSP_WALLET=... npx tsx examples/x402-session.ts --deposit-usdc 0.05 "first question" "second question"` |
| Solana Agent Kit plugin | `src/agent-kit/plugin.ts` | `createCuspPlugin({ baseUrl?, maxTokensPerRequest?, budgetMicro? })` |
| Agent frameworks | `examples/frameworks/` | Claude Agent SDK, `@openai/agents`, LangGraph, Vercel AI SDK: each on a key capped by its owner, every receipt checked (`npm run langgraph -- --json`) |
| pay.sh upstream | `src/pay/house-buyer.ts`, `../distribution/pay/cusp-gate.yml` | `pay gate api` in front of the house buyer |

The pay.sh listing, the agent skill and the Solana MCP source entry live in `../distribution/`. The skill is also served
at https://cusp.fi/skills/cusp/SKILL.md (`../public/skills/cusp/SKILL.md`, kept identical by a site test).

## MCP

| Tool | Does | Needs |
|---|---|---|
| `cusp_models` | Live models, cheapest price, endpoint count, tiers | nothing |
| `cusp_endpoints` | Every provider endpoint for a model | nothing |
| `cusp_providers` | Every provider in the directory, online first, with status, models and score; optional `model` filter | nothing |
| `cusp_quote` | The most a request can cost (from the 402), every way to pay it | nothing |
| `cusp_verify_receipt` | A receipt's provider signature and gateway countersignature, by id or `cusp` object | nothing |
| `cusp_receipt` | A past request's receipt, countersignature, anchor and audit | nothing |
| `cusp_top_up` | Faucet, deposit address and mints, pay per request | nothing |
| `cusp_chat` | One chat completion with its receipt checked; takes OpenRouter's `provider` preferences; returns `receiptUrl` and `budgetLeftMicro` | key |
| `cusp_account` | Credits, held and spent | key |
| `cusp_budget` | What the key may still spend: credits, the owner's rules and what is left under each, this server's own limits, and every refusal code with its rule and what would pass | key |
| `cusp_chat_x402` | One chat paid per request from the wallet, under `CUSP_X402_MAX_MICRO` | wallet (stdio) |
| `cusp_session_chat` | One chat paid from the x402 session: one deposit, then a signature per request, each charged its cost | wallet and `CUSP_X402_SESSION_MICRO` (stdio) |
| `cusp_session_status` | The session's channel, deposit, spend and what is left | same |
| `cusp_session_refund` | Closes the session; the unused deposit goes back to the wallet | same |

| Variable (stdio) | Meaning |
|---|---|
| `CUSP_API_URL` | gateway origin; default the public gateway |
| `CUSP_API_KEY` | a `cusp_sk_` key |
| `CUSP_WALLET` | a Solana keypair file: signs in for a key when there is none, and pays x402 requests |
| `CUSP_MAX_TOKENS` | per-request `max_tokens` ceiling, default 2048 |
| `CUSP_BUDGET_MICRO` | total micro-USDC of credits this server may spend |
| `CUSP_X402_MAX_MICRO` | total micro-USDC this server may pay with x402, default 100000 |
| `CUSP_X402_SCHEME` | how `cusp_chat_x402` pays: `exact` (default, the quoted price) or `upto` (what the answer cost) |
| `CUSP_X402_SESSION_MICRO` | the most micro-USDC a session may deposit; unset, there are no session tools |
| `CUSP_X402_STATE` | the folder sessions are kept in, default `~/.cusp/x402-sessions`; one process uses a session at a time |
| `CUSP_GATEWAY_KEY` | pin the gateway's countersigning key |

```bash
claude mcp add --transport http cusp https://api.cusp.fi/mcp --header "Authorization: Bearer $CUSP_API_KEY"   # remote
claude mcp add cusp --env CUSP_WALLET=$HOME/.config/solana/id.json -- npx tsx /path/to/cusp/agents/src/mcp/server.ts   # local, x402
```

No key? `npx tsx sdk/examples/signin.ts` signs in with a fresh Solana key and prints one.

## Agent Kit

```ts
import { KeypairWallet, SolanaAgentKit, createVercelAITools } from "solana-agent-kit";
import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {}).use(createCuspPlugin({ maxTokensPerRequest: 512 }));

const r = await agent.methods.cuspChat(agent, { model: "google/gemma-4-26b-a4b-it", messages: [{ role: "user", content: "Summarize CUSP." }] });
// r.text, r.provider, r.tier, r.costMicro, r.receiptOk
const tools = createVercelAITools(agent, agent.actions); // CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT, CUSP_GET_RECEIPT
```

The agent's own wallet signs the sign-in message the first time it pays. Nothing in the plugin sends a transaction.

## Test

```bash
npm ci
npm run typecheck
npm test                          # offline: every surface against an in-process fake gateway
../scripts/agents-e2e.sh          # the same surfaces live, against api/'s local dev stack
../scripts/agents-e2e.sh --devnet # live, against the public devnet gateway (a throwaway wallet signs in)
```
