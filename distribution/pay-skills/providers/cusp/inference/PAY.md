---
name: inference
title: "CUSP — open marketplace for AI inference"
description: "OpenAI-compatible chat completions from an open marketplace of inference providers anyone can run. Open-weight models (Qwen, Gemma, gpt-oss); each answer carries a provider-signed receipt and a gateway countersignature over the cost."
use_case: "Use for LLM chat completions, summarization, extraction and coding with open-weight models, choosing providers by price, speed or reputation, when you want a signed receipt saying which model build served the request."
category: ai_ml
service_url: https://cusp-api.08quant.workers.dev
version: v1
openapi:
  path: openapi.json
---

CUSP is one OpenAI-compatible endpoint in front of inference providers anyone
can run. A request picks a provider by price, throughput, latency or
reputation (OpenRouter's `provider` object, plus `min_tier`). Every answer
carries a `cusp` object (on the body, or on the final usage chunk of a stream):
the provider's signed receipt v1 over the exact request and response hashes,
model id, manifest root and token counts, and the gateway's countersignature
over what it billed. `GET /v1/generation?id=` returns it again later.

A receipt that checks out gives the `signed` tier: the provider claimed that
model build for this request and answer and cannot deny it. It does not prove
the model ran; the `metered`, `audited` and `re-executed` tiers, shown per
endpoint, come from CUSP's verifier.

## Spend-aware usage

- Call the free `GET /v1/models` first; pass the exact id it returns. Models
  with zero endpoints have no live provider.
- `GET /v1/models/{author}/{slug}/endpoints` lists each provider's price split
  (provider price plus 2% CUSP and 1% model developer), tier, score and speed.
- Set `max_tokens`: the per-request hold is prompt estimate plus `max_tokens`
  at the provider's price, and unused hold is released.
- Failed or empty completions are not billed.

## Listing status

Not submitted. The gateway runs on devnet with test tokens only, and the
catalog requires a live Solana mainnet 402. Today agents pay with an API key
from wallet sign-in (starter test credits) or a session-mode channel; the
house buyer in `distribution/pay/cusp-gate.yml` shows the pay.sh path.
`scripts/agents-e2e.sh --devnet` exercises the agent surfaces against the
live devnet gateway.
