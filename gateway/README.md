# CUSP gateway

Three local services, all plain Node (`node:http`, no framework), run with `tsx`:

| Service | File | Role |
|---|---|---|
| Gateway | `src/gateway.ts` | One OpenAI-compatible endpoint for buyers. Routes each request to a provider the buyer holds claims on, checks the channel balance and vouchers, verifies the provider's receipt, meters tokens, settles vouchers on chain, records misses with failover, and runs the verification service (uptime probes, latency, spot checks) that writes the CUSP Score inputs |
| Provider node | `src/provider-node.ts` | Runs in front of any OpenAI-compatible model server and signs a receipt for every request with the provider's registered receipt key |
| Stub model | `src/stub-model.ts` | **A labeled stub, not a language model.** Deterministic text that starts with `[stub]`, for local runs only |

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

`GET /cusp/status` reports the cluster, program id, relayer and attestor. While the protocol is paused, voucher
settlement and miss reports fail on chain; the gateway keeps the latest vouchers and retries until the pause lifts.

## A real model behind a provider node

`provider-node.ts` speaks to any OpenAI-compatible `/v1/chat/completions` (vLLM, llama.cpp server, Ollama, TGI)
and only needs `--backend` pointed at it and `--model` set to the registered model id. The spot checks in the
verification service recompute reference outputs only for the `cusp-stub/` family, and only on localnet. For real
models, spot checks would compare against a reference deployment of the registered weights, with a tolerance for
numeric non-determinism; that is not built yet, and is on the launch list in `../docs/mainnet-readiness.md`.

## Test

```
npm ci
npm run typecheck
npm test
```
