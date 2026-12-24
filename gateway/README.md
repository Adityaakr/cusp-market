# @cusp/gateway: shared building blocks

The CUSP gateway is now `../api/` (a Cloudflare Worker). This package holds the parts other packages reuse. The old
forward-market gateway, provider node and their end-to-end scripts were removed; they are in git history before
this change.

| Part | Path | Used by |
|---|---|---|
| Payment-channel spot code | `src/spot/` | `api/src/payments/` (x402 upto, MPP sessions, admission, settler) |
| Metering | `src/metering/` | token counting with a model's own tokenizer, prefix-cache accounting |
| Model registry | `src/registry/` | pinned Hugging Face manifests (`manifest.ts`, `hub.ts`), the provider claim check |
| Agent Registry mirror | `src/agent-registry/` | delivery outcomes and scores mirrored to the Solana Agent Registry (devnet) |
| Bench | `src/bench/` | throughput, metering and tokenizer-parity measurements |
| Request safety | `src/policy.ts` | generation deadlines, one request in flight per channel, request-nonce replay |
| Stub model | `src/stub-model.ts` | **A labeled stub, not a language model.** Deterministic text that starts with `[stub]`, for local tests only |

The buyer API, receipts and session mode are documented in `../docs/spec.md` and `../sdk/README.md`. To run a local
gateway, use `npm run dev:stack` in `../api/`.

## Test

```
npm ci
npm run typecheck
npm test
```
