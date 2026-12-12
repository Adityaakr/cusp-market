# Measurements (infra lane, December 2026)

These are the measurements behind plan items 5 and 6: metering (E3), a throughput harness (SUP 3.4), the E2 canary study widened to 8-bit and KV-cache quantization (SUP 1916), and the K11 time-lock spike. Everything ran on one laptop, an Apple M5 with 24 GB, using llama.cpp b11669 on Metal. **No launch model ran on its production hardware.** Each section says what was measured and what is still missing. Raw outputs are in `docs/measurements/`.

## Tokenizer parity and E3 metering

- **Parity** (`tokenizer-parity.json`): the gateway's pinned tokenizers.js against the Rust `tokenizers` reference. 23 of 23 inputs encode identically on the 7 distinct launch tokenizers. All 7 chat templates render identically to Jinja2 (3 of 3 conversations each). Kimi K3 is skipped because it uses tiktoken, not `tokenizer.json`. GLM Flash, Nemotron NVFP4 and Qwen4 FP8 share their base model's tokenizer.
- **E3** (`e3-metering-qwen3-8b.json`): 19 requests to llama-server running Qwen3-8B Q4_K_M. The engine's prompt count minus the gateway's was 0 on all 19. Completion was +1 on the 8 requests that stopped (the end token) and 0 on the 11 cut at the length limit. The billed amount equalled the engine's on 19 of 19, with 0 flagged for inflation. Cached-prefix counts on later turns matched the engine exactly.

## Throughput harness (SUP 3.4)

`gateway/src/bench/throughput.ts` drives any OpenAI-compatible server that streams usage (vLLM, SGLang, llama-server). Each request has a distinct prompt of exactly N tokens, counted with the model's pinned tokenizer and chat template and checked against the server's usage, and generates exactly M output tokens (`ignore_eos`). For each concurrency level it reports TTFT, TPOT, end-to-end latency, output tok/s and total tok/s. It also reports the measured peak as a share of SUP 3.4's break-even: an 8xH100 TEE node at $24.64/h ($17,987 a month) against $0.098 in / $0.294 out, blended 3:1 to $0.147/M, needs **46,561 total tok/s** around the clock.

Validation run (`throughput-qwen3-8b-q4km-apple-m5.json`): Qwen3-8B Q4_K_M, 768 in / 256 out, 12 requests per level. Every request came back at exactly 768 and 256 tokens.

| Concurrency | Output tok/s | Total tok/s | TTFT p50 | TPOT p50 |
|---|---|---|---|---|
| 1 | 20.0 | 80.2 | 1.57 s | 43.7 ms |
| 2 | 23.8 | 95.1 | 3.25 s | 55.4 ms |
| 4 | 39.1 | 156.4 | 5.90 s | 76.1 ms |

The peak, 156 tok/s, is 0.34% of break-even. That says nothing about the launch models: this is an 8B model at 4 bits on a laptop GPU that was also swapping. The run only shows the harness works end to end. **Missing for SUP 3.4:** one run per launch model on the production node (8xH100 or the TEE equivalent, under vLLM or SGLang at the production quantization), at concurrency up to the server's batch limit. The command is the same with `--server` pointed at that node; `--node-cost-hour`, `--price-in` and `--price-out` take the actual quote.

## E2 widened: can canaries catch a quieter downgrade? (SUP 1916)

`gateway/src/bench/canary.ts` sends 24 fixed prompts (greedy, 48 tokens, `top_logprobs` 5) to a reference and to each candidate. For each canary it records whether the output matches exactly, the share of reference tokens matched before the first divergence, the |Δ logprob| of every matched token, and whether the reference token was in the candidate's top 5 where they diverged. It then scores two rules over k random canaries: E2's prefix rule (pass when at least 60% of canaries match at least half the reference tokens), and a logprob rule whose threshold sits just above the worst honest canary. `--cache DIR` saves each server's outputs, so the servers can be measured one at a time.

Reference: Qwen3-8B Q4_K_M on Metal, thinking off. Each candidate ran in its own fresh server process (`canary-e2-qwen3-8b.json`).

| Candidate | Honest? | Exact | ≥ half matched | Mean prefix | Mean \|Δ logprob\| (p95) |
|---|---|---|---|---|---|
| Same config, new process | yes | 24/24 | 24/24 | 1.000 | 0.0000 (0.0000) |
| Same, 4 requests in flight (batched) | yes | 23/24 | 24/24 | 0.984 | 0.0020 (0.012) |
| Same weights on CPU (`-ngl 0`) | yes | 16/24 | 20/24 | 0.800 | 0.0164 (0.108) |
| KV cache q8_0 | no | 22/24 | 23/24 | 0.955 | 0.0028 (0.019) |
| KV cache q4_0 | no | 7/24 | 11/24 | 0.512 | 0.0263 (0.161) |
| Weights Q3_K_M (requantized) | no | 2/24 | 3/24 | 0.282 | 0.0407 (0.309) |

Probability a rule gets it wrong (for honest hosts, wrongly failed; for the others, wrongly passed), assuming independent canaries:

| Candidate | Prefix rule k=5 | k=10 | k=20 | Logprob rule k=5 | k=10 | k=20 |
|---|---|---|---|---|---|---|
| Same weights on CPU (honest) | 3.5% | 1.5% | 0.3% | 0 | 0 | 0 |
| KV cache q8_0 | 99.9% | ~100% | ~100% | 100% | 100% | 100% |
| KV cache q4_0 | 42% | 28% | 15% | 99.5% | 99.9% | ~100% |
| Weights Q3_K_M | 1.6% | 0.05% | <0.001% | 79% | 79% | 81% |

What this says:

1. **Hardware is the biggest source of honest drift.** The same weights on the same machine reproduce exactly, and batching barely moves them. On a different backend (CPU against Metal), the outputs diverge on a third of the canaries. The reference has to run on the same hardware and kernels as the provider, or the honest band swallows real downgrades. A logprob threshold set to admit the CPU run admits KV q4_0 almost always and Q3 weights 79% of the time. **The logprob rule is only usable with a same-hardware reference.** Its 0% honest error rates above are also in-sample, since the threshold was set from those same runs.
2. **A KV cache at q8_0 cannot be told apart by output canaries.** It sits inside the honest band: on every metric it is closer to the reference than the honest CPU run, and only slightly further than honest batching. If CUSP needs to forbid it, the check has to come from elsewhere: attested runtime configuration (TEE) or the engine's reported cache type.
3. **3-bit weights are caught, and 4-bit KV mostly is.** With k = 20, the prefix rule passes Q3 weights effectively never, but still passes KV q4_0 15% of the time.

**Missing for SUP 1916:**
- **fp8 weights.** This study needs the reference in high precision (BF16) so fp8 E4M3 can be simulated, per tensor and per 128x128 block, by fake-quantizing those weights. The 8 GB BF16 file (unsloth/Qwen3-4B-GGUF@22c9fc8, sha256 `f59dbdf0…`) failed to download here: the connection reset repeatedly and stalled at 5.17 GB. Q8_0 from a Q4_K_M source would only re-quantize 4-bit weights, so it was not run.
- **Real fp8 (W8A8).** fp8 on H100 or Ada also quantizes activations and uses different kernels, so a weights-only simulation would be a lower bound on the drift. The real measurement needs an fp8-capable GPU under vLLM or SGLang, with the BF16 reference on the same GPU type, which is finding 1 again.
- **Larger k and more prompts.** 24 canaries put wide error bars on these rates. A production canary set should be a few hundred prompts, sampled per check.

## K11 time-lock spike

See [spikes/k11-tlock.md](spikes/k11-tlock.md). drand tlock works in Node and in the browser. Sealing a bid takes 18-58 ms (median, Node and Chrome). Opening a past round takes 0.1-0.3 s, including the beacon fetch. The ciphertext is 710 bytes armored for the 113-byte reveal payload. Use the first round **at or after** `commit_end` plus a clock margin, not tlock's `roundAt`.

## Reproducing

```
# E3 and throughput against any OpenAI-compatible server
cd gateway
npx tsx src/bench/metering-e3.ts --server URL --catalogue registry/launch-catalogue.json --slug qwen3-8b --cache DIR --out e3.json
npx tsx src/bench/throughput.ts --server URL --catalogue registry/launch-catalogue.json --slug qwen3-8b --cache DIR \
  --model NAME --concurrency 1,2,4,8,16 --requests 32 --template-kwargs '{"enable_thinking":false}' --out tp.json
# Canaries: one server at a time, sharing a cache
npx tsx src/bench/canary.ts --reference URL --candidate NAME=URL@1 --honest NAME --cache DIR \
  --template-kwargs '{"enable_thinking":false}' --out canary.json
```
