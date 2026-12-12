---
name: inference
title: "CUSP — forward market for LLM inference on Solana"
description: "OpenAI-compatible chat completions from bonded providers on CUSP, the forward market for LLM inference on Solana. Open-weight models (Qwen, DeepSeek, GLM, Kimi, gpt-oss); each response carries a provider-signed receipt verifiable on chain."
use_case: "Use for LLM chat completions, text generation, summarization, extraction and coding with open-weight models, paid per token in USDC with no account, when you want a signed receipt proving which model and weights served the request."
category: ai_ml
service_url: https://gateway.cusp.invalid
version: v1
openapi:
  path: openapi.json
---

CUSP is the forward market for LLM inference on Solana. Providers sell blocks of
tokens for a model and delivery month, post a bond that is slashed for missed
delivery, and serve through one OpenAI-compatible gateway. Every response
carries a provider-signed receipt in `x-cusp-receipt` (and in the body under
`cusp.receipt`): provider, registered receipt key, the reference weights hash
of the model, request and response hashes and token counts. A client can check
it against the chain instead of trusting the gateway.

Payment is per token, from the response `usage` block: `x402 upto` or an MPP
`session`, both settled in USDC on the Solana Foundation payment-channels
program (`CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`). The client authorizes
a ceiling per request; it is charged the metered tokens and the rest is
refunded.

## Spend-aware usage

- Call the free `GET /v1/models` first when no model is chosen; pass the exact
  id it returns.
- Set `max_tokens`: completion tokens are billed at the same rate as prompt
  tokens, and the per-request ceiling caps a runaway answer.
- Keep system prompts short and reuse them; every prompt token is metered.
- Streaming is not supported yet; send `stream: false` (or omit it).
- `GET /cusp/market` is free and shows forward prices by delivery month. An
  agent with steady volume should buy claims on CUSP directly (cheaper than
  per-call spot) through the CUSP MCP server or the Solana Agent Kit plugin.

## Listing status

Not submitted. `service_url` is a placeholder (`.invalid`) until CUSP runs a
public HTTPS gateway on mainnet; the catalog requires a production domain and
a live Solana mainnet 402. The payment flow this entry describes is
exercised end to end on local validators by `scripts/agents-e2e.sh`.
