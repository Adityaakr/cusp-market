# CUSP in agent frameworks

Four small agents, one per framework, each buying real inference on CUSP inside a spending cap. Every run:

1. gets a key that may spend at most `CUSP_CAP_MICRO` (default 20000 micro-USDC, 0.02 USDC) and only on one model. The
   gateway enforces both before any money is held, so the agent cannot spend past them, whatever it does;
2. runs the agent: it calls a tool and answers;
3. checks every answer's receipt (the provider's signature and the gateway's countersignature) with `@cusp/sdk`, shows
   the key refusing a model it may not use (`model_not_allowed`), compares what was spent with the key's own record, and
   revokes the key.

| Framework | File | How CUSP fits |
|---|---|---|
| Claude Agent SDK | `claude-agent-sdk.ts` | Claude is the agent; CUSP's MCP server (`../../src/mcp/server.ts`, stdio) is its only tool set. Claude reads `cusp_budget`, buys one answer with `cusp_chat`, reports the receipt |
| Agents SDK (`@openai/agents`) | `openai-agents.ts` | The agent's model is a CUSP model, through `OpenAIChatCompletionsModel` pointed at CUSP's chat completions endpoint. Tracing is off |
| LangGraph | `langgraph.ts` | A two-node `StateGraph` (model, tools) with `ChatOpenAICompletions` pointed at CUSP |
| Vercel AI SDK | `vercel-ai-sdk.ts` | `generateText` with `@ai-sdk/openai-compatible` pointed at CUSP, a tool and `isStepCount(4)` |

The three that run a CUSP model as the agent's brain share `cusp.ts`: the fetch they are given refuses a request once
the run has spent its cap, clamps `max_tokens` to `CUSP_MAX_TOKENS` (default 1024), turns Qwen3's thinking off unless
`CUSP_THINKING=on`, and records each answer from the gateway's headers (`cusp-request-id`, `cusp-cost-micro`,
`cusp-receipt-url`, `cusp-budget-left-micro`).

## Run

Node 22 or later.

```bash
npm ci
npm run openai-agents
npm run langgraph
npm run vercel-ai-sdk
npm run claude-agent-sdk        # Claude runs on this machine's Claude Code login, or ANTHROPIC_API_KEY
npm run langgraph -- --json     # the report as JSON: answers, costs, receipt checks, the refusal, the key's own spend
```

| Variable | Meaning |
|---|---|
| `CUSP_WALLET` | A Solana keypair file. It signs in (a signed message, no transaction) and makes the run's key, then revokes it. Unset: a throwaway wallet in the temp folder, which gets starter credits while the daily allowance lasts |
| `CUSP_API_KEY` | Use this key instead, as it is; its owner set its rules on https://cusp.fi/app/keys |
| `CUSP_CAP_MICRO` | The run's cap, micro-USDC (default 20000) |
| `CUSP_MODEL` | The model; default the cheapest live one that can call tools |
| `CUSP_MAX_TOKENS` | Per-request ceiling (default 1024) |
| `CUSP_API_URL` | Gateway origin (default https://api.cusp.fi) |

A run exits 0 only when every answer's receipt checked out and the key's spend stayed within its cap.

```bash
npm run typecheck
npm test                         # the budget guard, offline
```
