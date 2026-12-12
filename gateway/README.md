# CUSP gateway

Three local services, all plain Node (`node:http`, no framework), run with `tsx`:

| Service | File | Role |
|---|---|---|
| Gateway | `src/gateway.ts` | One OpenAI-compatible endpoint for buyers. Authenticates every request (signed by the channel's session key), validates it against the model's manifest, routes it to a provider the buyer holds claims on, checks the channel balance and vouchers with one request in flight per channel, verifies the provider's receipt, meters tokens with the model's tokenizer, settles vouchers on chain, records misses with failover, and runs the verification service (uptime probes, latency, spot checks) that writes the CUSP Score inputs |
| Policy | `src/policy.ts` | The money-safety rules, free of I/O: manifest validation, failure taxonomy, miss sizing and caps, generation deadlines, metering, in-flight locks, nonce replay, grace alerts |
| Provider node | `src/provider-node.ts` | Runs in front of any OpenAI-compatible model server and signs a receipt for every request with the provider's registered receipt key. Passes a backend 4xx through as a 4xx |
| Stub model | `src/stub-model.ts` | **A labeled stub, not a language model.** Deterministic text that starts with `[stub]`, for local runs only. Test controls: `--tps`, `--context`, `--inflate-usage` |

The protocol and the HTTP wire format are documented in `../docs/protocol.md` and `../sdk/README.md`.

## Run

The usual way is through the repository scripts, which also start a validator and deploy the program:

```
scripts/e2e.sh           # the full market cycle, then exit
scripts/local-stack.sh   # a seeded market that keeps running
```

By hand, against a validator with the program deployed:

```
npx tsx src/stub-model.ts --port 18101 --model cusp-stub/llama-3.1-8b-instruct --weights llama-3.1-8b-instruct

npx tsx src/provider-node.ts --port 18201 --backend http://127.0.0.1:18101 \
  --provider <provider PDA> --receipt-key receipt-keypair.json \
  --model cusp-stub/llama-3.1-8b-instruct --weights-hash <registered weights hash>

npx tsx src/gateway.ts --port 18080 --cluster localnet \
  --relayer relayer-keypair.json --attestor attestor-keypair.json --data .local/gateway
```

The relayer pays fees for voucher settlement. The attestor must be the config's `attestor` for miss reports and
attestations to land. Gateway flags:

| Flag | Env | Default | Meaning |
|---|---|---|---|
| `--cluster` | `CUSP_CLUSTER` | `localnet` | `localnet` or `mainnet-beta`. Picks the default RPC URL and the USDC mint the protocol config must use; the gateway refuses to start if the deployed config settles in another mint, and warns when the protocol is paused |
| `--rpc` | `CUSP_RPC` | the cluster's | RPC URL override (use a dedicated provider on mainnet) |
| `--program-id` | `CUSP_PROGRAM_ID` | the localnet id | the deployed program |
| `--settle-ms` | | 4000 | how often vouchers settle |
| `--attest-ms` | | 5000 | probe and spot-check interval; every second round is written on chain |

Provider node flag: `--decode-tps` (declared decode rate, default 20; the backend gets `max_tokens` at this rate,
with slack).

`GET /cusp/status` reports the cluster, program id, relayer and attestor. While the protocol is paused, voucher
settlement and miss reports fail on chain; the gateway keeps the latest vouchers and retries until the pause lifts.

Against any RPC that is not on this machine, the gateway checks the protocol config first and refuses to start if
it is under the real-money floors (48 h dispute and grace windows, 1,000 USDC minimum bond; see `../sdk/README.md`),
and it refuses requests for models it cannot meter with its own tokenizer.

## What providers see

Only the normalized request (`model`, `messages`, `max_tokens`, `temperature`, `seed`) and an opaque
`x-cusp-request-id`. No buyer, block or channel: a provider cannot tell a buyer's request from a verifier's probe,
and receipts carry no block or channel.

## Alerts

`GET /cusp/status` lists alerts, also written to `alerts.jsonl` in the data directory and to stderr:
`voucher_past_grace` (a voucher can no longer settle, or `settle_batch` skipped it; it is never marked settled),
`voucher_near_grace` (24 h, or half of a shorter grace, before that happens), `miss_past_grace` and
`token_deviation` (a provider's token count is off the gateway's by more than max(1%, 32) after its usual bias; the
lower count is billed).

## A real model behind a provider node

`provider-node.ts` speaks to any OpenAI-compatible `/v1/chat/completions` (vLLM, llama.cpp server, Ollama, TGI)
and only needs `--backend` pointed at it and `--model` set to the registered model id. The spot checks in the
verification service recompute reference outputs only for the `cusp-stub/` family, and only on localnet. Real
models get no output check: `/v1/models` and every response say `verification: "not-verified"`, and the app shows
their spot-check component as not verified. Exact-match checks would fail honest providers of real models
(temperature 0 is not deterministic across engines), so their verification is statistical and is not built yet; it
is on the launch list in `../docs/mainnet-readiness.md`. The gateway also has no tokenizer for real models yet, so it
cannot meter them independently.

## Test

```
npm ci
npm run typecheck
npm test
```
