# CUSP agent quickstart: an agent on a budget

Five steps from nothing to an agent that buys inference on CUSP, cannot spend past the limit its owner set, and checks
every answer's receipt. For the whole developer guide see https://cusp.fi/agents/developers.md; for the safety
contract every agent follows see https://cusp.fi/agents.md.

## 1. The owner makes a key with a budget

The owner signs in with a Solana wallet (a signed message, no transaction) and creates a key carrying its own rules.
Only the owner's wallet session can set or widen them: an agent holding the key cannot raise its own limits. The
easy way is https://cusp.fi/app/keys. The same in code, with `@cusp/sdk`:

```ts
import { CuspApi } from "@cusp/sdk/api";

const { client } = await new CuspApi().signIn(walletAddress, (message) => wallet.signMessage(message));
const { key } = await client.createKey("research-agent", {
  request_cap_micro: "20000",         // 0.02 USDC per request, at its worst case
  daily_cap_micro: "100000",          // 0.10 USDC per UTC day
  total_cap_micro: "500000",          // 0.50 USDC over the key's life
  allowed_models: ["qwen/qwen3-8b", "google/gemma-4-26b-a4b-it"],
  max_price: { prompt: 0.1, completion: 0.3 },   // USDC per 1M tokens, fees included
  min_tier: "signed",
  rate_limit_per_min: 30,
  expires_at: Date.now() + 7 * 24 * 3600 * 1000,  // a week
  approval_above_micro: "10000",      // the owner approves any request that may cost more
});
```

Every field is optional; null means no rule. The others: `backup_model` (answers when the asked model is offline or
over `max_price`) and `allowed_providers` (provider ids or names). Or over HTTP: `POST /v1/auth/challenge` `{ wallet }`,
sign the message, `POST /v1/auth/verify` `{ message, token, signature }` for a session token, then `POST /v1/keys` with
the same fields. `PATCH /v1/keys/{prefix}` changes a rule (null clears it) or pauses the agent (`paused: true`);
`DELETE /v1/keys/{prefix}` stops it for good; `POST /v1/agents/stop` stops every key of the account at once.
`GET /v1/keys/{prefix}/activity` is the agent's spend log: requests with their receipt hashes, refusals, approvals.

## 2. Connect the agent

Either through MCP:

```sh
claude mcp add --transport http cusp https://api.cusp.fi/mcp --header "Authorization: Bearer $CUSP_API_KEY"
```

or as a chat-completions endpoint: base URL `https://api.cusp.fi/v1`, the key as the bearer token. Any client or
framework that speaks chat completions works unchanged.

## 3. Read the budget before spending

`cusp_budget` (MCP) or `GET /v1/account` (HTTP) says what the key may still spend and why:

| Field (`cusp_budget`) | Meaning |
|---|---|
| `leftMicro` | the least of everything below: the most the next requests may cost in total |
| `creditsMicro`, `heldMicro` | credits not yet held, and what requests in flight hold |
| `rules` | the owner's policy: `requestCapMicro`, `dailyCapMicro`, `totalCapMicro`, `allowedModels`, `backupModel`, `allowedProviders`, `minTier`, `maxPrice`, `rateLimitPerMin`, `expiresAt`, `approvalAboveMicro`, `paused`, with `dailyLeftMicro` and `totalLeftMicro` |
| `local` | the MCP server's own limits: `maxTokensPerRequest`, `budgetMicro` and what is left of it |
| `refusals` | every refusal code, the rule it names and what would pass |

`cusp_quote` gives the most one request can cost before it is sent. Refuse it yourself if it is above `leftMicro`.

## 4. Run a request and read what is left

`cusp_chat` runs one request and checks its receipt. Over HTTP, `POST /v1/chat/completions`. Every answer carries:

| Header | Meaning |
|---|---|
| `cusp-request-id` | the request; use it to look up or check the receipt |
| `cusp-cost-micro` | what it cost, micro-USDC (`17` is 0.000017 USDC) |
| `cusp-provider`, `cusp-model`, `cusp-tier` | who answered, with which model, at which verification tier |
| `cusp-receipt-url` | where its signed receipt and the gateway's countersignature are kept |
| `cusp-budget-left-micro` | what the key may still spend: the least of the funds left and each of its caps |
| `cusp-funds-left-micro` | what the paying credits or channel have left |
| `cusp-key-daily-left-micro`, `cusp-key-total-left-micro` | what is left under each of the key's caps, when it has one |

A stream counts its whole hold as spent in these headers until it ends. Qwen3 thinks before it answers; send
`reasoning: { effort: "none" }` (or `thinking: false` to `cusp_chat`) when a short answer is all you need.

### When CUSP refuses

The gateway checks the key's policy before it routes or holds any money, so a refusal costs nothing. The body is
`{ error: { message, type, code, rule, ... } }`; `cusp_chat` returns the same as JSON with `next`, what would pass.

| Status | `code` | `rule` | What would pass |
|---|---|---|---|
| 401 | `agent_revoked` | `revoked` | nothing: the key is dead |
| 403 | `policy_hash_mismatch` | `policy_hash` | the owner signs the current rules on Solana |
| 403 | `agent_not_registered` | `registration` | the owner registers this agent on Solana |
| 403 | `agent_owner_mismatch` | `registration` | nothing: Solana names another owner for this agent |
| 503 | `chain_unavailable` | `registration` | Solana did not answer: wait a minute and retry |
| 403 | `agents_stopped` | `agents_stopped` | the owner resumes all agents |
| 403 | `agent_paused` | `paused` | the owner resumes this agent |
| 403 | `agent_expired` | `expires_at` | the owner moves `expires_at` |
| 403 | `model_not_allowed` | `allowed_models` | a model in `error.allowed_models`, or `cusp/auto` to pick among them |
| 403 | `provider_not_allowed` | `allowed_providers` | an allowed provider comes online (`error.live_providers`), or the owner widens the list |
| 403 | `tier_not_allowed` | `min_tier` | an endpoint at `error.min_tier` serves the model (`error.best_tier` is the best now) |
| 403 | `price_above_key_limit` | `max_price` | `error.cheapest` is the cheapest offer; the owner can raise the limit |
| 403 | `request_cap` | `request_cap_micro` | a smaller `max_tokens` or a shorter prompt |
| 403 | `approval_required` | `approval_above_micro` | the owner approves (below) |
| 403 | `approval_invalid` | `approval_above_micro` | send the request again without the approval to ask anew |
| 429 | `agent_rate_limit` | `rate_limit_per_min` | wait `error.retry_after_s` seconds |
| 403 | `key_total_cap` | `total_cap_micro` | nothing until the owner raises it: stop and tell the owner |
| 429 | `key_spend_cap` | `daily_cap_micro` | wait for 00:00 UTC, or a cheaper request (`error.left_micro` is what is left) |
| 429 | `daily_spend_cap` | | the account's own daily cap: wait for 00:00 UTC |
| 402 | `insufficient_balance` | | a smaller `max_tokens`, the owner adds credits (`cusp_top_up`), or pay per request with x402 |

**Approval.** A request whose worst case is above `approval_above_micro` is refused with `approval_required` and an
`approval_id`; the owner sees it on https://cusp.fi/app/agents. Tell the owner, poll `cusp_approval { approvalId }`
(`GET /v1/approvals/{id}`) until it is `approved`, then send exactly the same request again with `approvalId` (over
HTTP, the header `x-cusp-approval: <approval_id>`). An approval is used once, for that request only, and expires an
hour after it was asked for.

Tell the owner which rule stopped the agent. Never look for a way around one.

## 5. Check the receipt

`cusp_chat` already checks each answer against the request sent and the bytes received (`receiptOk`,
`failedChecks`). To check any answer again, later or from elsewhere: `cusp_verify_receipt { requestId }`, or
`new CuspBuyer().verifyReceipt({ requestId })` in `@cusp/sdk`. It checks the provider's Ed25519 signature over the
receipt and the gateway's countersignature over the receipt hash, request id and billed amount. The `signed` tier
says the provider claimed this model for this exact request and answer; it does not prove the model ran. What each
tier proves: https://cusp.fi/verification.

## No key: pay per request with x402

An agent with its own wallet can pay each request directly: send the request with no key, read the price from the
`402`, pay it with one USDC transfer, and get the answer with its receipt. The reference agent refuses any price
above its cap before anything is signed:

```sh
CUSP_WALLET=~/agent-wallet.json npx tsx agents/examples/x402-agent.ts --max-usdc 0.01 "Name one prime number."
```

The same from MCP: the local stdio server with `CUSP_WALLET` set offers `cusp_chat_x402`, capped by
`CUSP_X402_MAX_MICRO`. More than a few calls: an x402 session makes one deposit, charges each answer what it cost and
refunds the rest (`agents/examples/x402-session.ts`; from MCP, set `CUSP_X402_SESSION_MICRO` too). Details:
https://cusp.fi/agents/developers.md section 4.

## In an agent framework

Each example runs a real request on a key capped by its owner, then checks every receipt and the key's own record of
what it spent. Source: https://github.com/Adityaakr/cusp-market/tree/main/agents/examples/frameworks.

| Framework | How CUSP fits |
|---|---|
| Claude Agent SDK | CUSP's MCP server is the agent's tool set: `mcpServers: { cusp: { type: "stdio", command: "npx", args: ["tsx", "agents/src/mcp/server.ts"], env: { CUSP_API_KEY, CUSP_BUDGET_MICRO } } }` |
| `@openai/agents` | `new OpenAIChatCompletionsModel(client, "qwen/qwen3-8b")`, where `client` is the SDK's chat client made with `baseURL: "https://api.cusp.fi/v1"` and the CUSP key |
| LangGraph | `new ChatOpenAICompletions({ model: "qwen/qwen3-8b", apiKey: CUSP_API_KEY, configuration: { baseURL: "https://api.cusp.fi/v1" } })` in a `StateGraph` |
| Vercel AI SDK | `createOpenAICompatible({ name: "cusp", baseURL: "https://api.cusp.fi/v1", apiKey: CUSP_API_KEY })` with `generateText` |

```sh
cd agents/examples/frameworks && npm ci
npm run langgraph -- --json     # the report: answers, costs, receipt checks, the key's refusal of another model, its own spend
```
