# Agent toolkit end to end, live (devnet)

2026-12-25, against `https://api.cusp.fi`. Every run used a key with a spending cap made for that run by a throwaway
wallet (signed in with a message, no transaction) and revoked when it ended. Wallet `3swsEB64…Tc` is the e2e credits
wallet from `agents-e2e-devnet.md`; nothing here moved SOL.

## Four agent frameworks (`agents/examples/frameworks/`)

Each run: a key with `total_cap_micro` and `daily_cap_micro` of 20000 (0.02 USDC) and `allowed_models: ["qwen/qwen3-8b"]`
(the cheapest live model that can call tools), the framework's agent calls a tool and answers, then the run checks
every receipt by request id, compares its spend with the key's own record, and asks the key for another model.

| Framework | Answers (request id, cost in micro-USDC) | Receipts | Spent / key's record / cap | Other model |
|---|---|---|---|---|
| `@openai/agents` | `01MAPP108H3Q9EKY4E99ZN5ND2` 19, `01MAPP12JSBRGAZVSEYB4KD2Y2` 33 | 2 of 2 check out | 52 / 52 / 20000 | 403 `model_not_allowed` |
| Vercel AI SDK | `01MAPP25W00GX9B3XM994FRC08` 19, `01MAPP28H437CBZSSPCV28FRRW` 33 | 2 of 2 | 52 / 52 / 20000 | 403 `model_not_allowed` |
| LangGraph | `01MAPP3RSF8QR0W1XQE5QAE4MH` 19, `01MAPP3W30CK3N6782AN7T93H2` 33 | 2 of 2 | 52 / 52 / 20000 | 403 `model_not_allowed` |
| Claude Agent SDK | `01MAPP7CJ2E7GGEC1BHHAPGV4E` 10 | 1 of 1 | 10 / 10 / 20000 | 403 `model_not_allowed` |

In the three where a CUSP model is the agent, the first answer is the tool call and the second the final answer. In the
Claude Agent SDK run, Claude used only CUSP's MCP tools over stdio: it read `cusp_budget`, made one `cusp_chat` with
`thinking: false`, and reported the answer, provider, cost and `receiptOk`. Every answer came from provider
[EgeYUAWd…nmuk](https://explorer.solana.com/address/EgeYUAWdP2q8fMztDnZ4j2VzqxbnxgCzu3JJ8xnNnmuk?cluster=devnet), tier
`signed`: the provider claimed that model for that exact request and answer; it does not prove the model ran.

The first try of `@openai/agents` had Qwen3 think through all 256 tokens and return nothing (67 micro-USDC billed,
`finish_reason: length`). The examples now turn Qwen3's thinking off and allow 1024 tokens, and `cusp_chat` takes
`thinking: false`.

## x402 and the MCP server (`agents/test/live-e2e.test.ts`, three gates)

| Gate | Result | On chain |
|---|---|---|
| mcp-remote: no key, the tools that spend nothing, a quote, refusals | pass (the public gateway still offers the 6 tools it had before this change) | |
| x402: the reference agent refused a price above 0.000001 USDC with exit 2 and nothing moved, then paid 11 micro-USDC under a 0.01 USDC cap; the wallet fell by exactly 11; receipt and stored receipt check out | pass | [4fFaK7KS…vUieV](https://explorer.solana.com/tx/4fFaK7KSiJu1NoeYx2zvJnKsCGDMUaCj49NUrQuQr7MM5x34bMjV2X3HYWQRZCSuaVJ7HyiDYTXCVK2RKf7vUieV?cluster=devnet) |
| mcp-stdio: the local server with a wallet offers 11 tools (with `cusp_providers` and `cusp_budget`); `cusp_chat_x402` paid 11 micro-USDC | pass | [g8yvMsku…o1N9g5](https://explorer.solana.com/tx/g8yvMskuqRB5y1KJz13vybcgvBZmfJCca2VuaD6yxZJVTZcjk7PSbpHoGKqAHECbDijudvY6UsiTT9a2Bo1N9g5?cluster=devnet) |

## The new answer headers (local Worker, `npm run dev:stack`)

The public gateway does not send these until `api/` is deployed. Under `wrangler dev` with the stub nodes:

- A plain answer (cost 3) carried `cusp-receipt-url`, `cusp-funds-left-micro: 1999997` and
  `cusp-budget-left-micro: 1999997`. A streamed one counted its hold as spent in its headers; the account showed the
  actual cost once it ended.
- A key with `total_cap_micro: "12"`: the first answer (cost 3) carried `cusp-key-total-left-micro: 9` and
  `cusp-budget-left-micro: 9` (the cap, not the funds, was the lower); another model was refused with 403
  `model_not_allowed` (`rule: allowed_models`); a request whose worst case passed the cap with 403 `key_total_cap`
  (`rule: total_cap_micro`); `cusp_budget` with a server budget of 5 gave `leftMicro: 5`.
