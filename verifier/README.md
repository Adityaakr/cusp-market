# cusp-verifier

The CUSP verifier decides each endpoint's verification tier and score, and posts the evidence on devnet. Admission,
canaries, the feed recount and an hourly verdict per checked endpoint run on a schedule in a Worker of their own
(`worker/`); the gateway routes by those verdicts (`api/src/verifier/standing.ts`). The daily score tree and
re-execution run from the command line on a machine (`src/cli.ts`). The contract is
`docs/spec.md` sections 6 and 9.

| Part | Where | What it does |
|---|---|---|
| api contract | `src/api/` | Signed verifier requests, the feed and report types, gateway and reference-engine clients |
| Admission | `src/admission/` | The published rule set a new endpoint must pass, including K2-Vendor-Verifier-style tool checks |
| Canaries | `src/canary/` | Traffic-shaped prompts bought with ordinary API keys, the reference band, the binomial decision |
| Recount | `src/recount/` | Pinned-tokenizer recount through `meter()`, credit notes with the gateway's rounding |
| Schedule | `src/loop.ts`, `worker/` | Admission for every connected endpoint, retries, canaries, and the provider's status on chain |
| Service | `src/verifier.ts`, `src/store.ts` | Bookkeeping, per-endpoint verdicts (tier, flags, incidents), feed ingestion, report posting |
| Re-execution | `src/difr/`, `difr/` | Secret 2% sample with commit-and-reveal, the Token-DiFR re-scoring service (Python, vLLM), calibration per deployment class, the z-test |
| Claims and usage | `src/claims/` | `cusp.json` claim evidence for `attest_model_claim`; the daily usage root of developer shares for `fund_dev_vaults` |
| Score v1 | `src/score/` | Wilson lower bounds, the 14-day window, the probation and fault gate, `score_bps` |
| Evidence trees | `src/merkle.ts`, `src/leaves.ts` | Score, usage and receipt leaves; sorted-pair Merkle trees and proofs |

## What each tier rests on

- `metered`: every response is recounted with the model's pinned tokenizer and chat template. Billing beyond the
  recount is credited back. Responses with tool calls are not recounted.
- `audited`: temperature-0 canaries, indistinguishable from traffic at the node, stay inside the band of CUSP's
  reference deployment. It does not prove anything about a single request, catch 8-bit quantization, or catch a
  provider that spots canaries.

## Run

The re-scoring service runs next to a vLLM reference on the GPU class being judged:

```
cd verifier/difr && uv sync --extra vllm
uv run python -m cusp_difr.server --model /models/qwen3-8b --manifest-root <root> --port 8765
npx tsx src/cli.ts difr-calibrate --scorer http://127.0.0.1:8765 --manifest <root> --quantization bf16 --engine vllm \
  --engine-version 0.11.2 --gpu-class nvidia-rtx-4090 --honest http://<honest vllm>@qwen3-8b \
  --challenger awq-4bit=http://<awq vllm>@qwen3-8b-awq --challenger wrong-model=http://<other>@qwen3-4b
```

```
npx tsx src/cli.ts run --api https://<api> --keys keys.json --verifier-key verifier.json \
  --reference <manifestRoot>=http://<reference engine>@<engine model name>
```

`keys.json` holds ordinary API keys of the verifier's buyer accounts, so canaries look like any buyer's requests.
`--reference` points at CUSP's own deployment of the pinned weights, on the same engine and hardware class as the
providers it judges (E2: cross-hardware drift is the largest honest error). One-shot commands: `admission`,
`canary`, `verdicts`, `score` (see `src/cli.ts`).

### The Worker

`cusp-verifier` wakes every 5 minutes, checks new endpoints against stored reference answers, recounts up to 100
requests the gateway served, and reports to `cusp-api` over a service binding: admissions at once, and each checked
endpoint's tier, flags and score at least hourly (never right after an audit canary). `GET /` on it shows the
reference sets, each endpoint's admission and latest verdict, and the feed position.

```
npx tsx scripts/build-references.ts    # once per manifest, against an engine serving the pinned weights
npx wrangler deploy                    # after cusp-api
npx wrangler secret put VERIFIER_KEY   # 32-byte seed as hex: in cusp-api's VERIFIER_KEYS, and an attestor on chain
npx wrangler secret put BUYER_KEYS     # JSON array of the buyer accounts' API keys
npx tsx scripts/put-references.ts --worker https://<worker> --key verifier.json --file references.json
```

Keep reference files out of the repo: a node that had them could replay them.

## Develop

```
npm ci --prefix sdk && npm ci --prefix gateway && npm ci --prefix verifier
npm --prefix verifier run typecheck
npm --prefix verifier test
```

Tests run offline: `test/support/` has a tiny pinned tokenizer, stub models (honest, drifting, substitute) and an
in-process gateway with the verifier routes, so the V1 checks run without weights or network.

`test/e2e/api-canaries.ts` runs the same checks against the real `api/` under `wrangler dev`, with four providers
connected over the node protocol (honest, drifting, 3% usage padding, substitute) on stub models
(`npm ci --prefix api` first).

`test/e2e/routing-loop.ts` runs the Worker's loop against the real `api/` under `wrangler dev` with three stub
providers (honest, a substitute, and one on probation with almost no stake): the substitute fails admission and leaves
routing with the reason on its endpoint, the verifier's canaries still reach it, and the provider on probation stops
getting requests at 20 × its stake. It writes its evidence to `CUSP_A1_OUT`.

`verifier/difr` has its own tests on synthetic logits (`uv run pytest` inside it, no model or GPU needed).

`test/score-vectors.json` is shared with the program's tests. Regenerate it with
`npx tsx scripts/score-vectors.ts` (run inside `verifier/`), and check that it is current with `--check`.
