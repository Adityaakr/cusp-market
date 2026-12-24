# cusp-bench

Replays the same traffic against an inference engine or the CUSP gateway and reports what a buyer gets: how fast replies
arrive, how many are correct, and what 1,000 good ones cost. Use it to choose a model, an engine, a GPU or a setting by
changing one thing at a time.

```sh
npm ci --prefix sdk && npm ci --prefix node && npm ci --prefix api && npm ci --prefix bench
npm run ci --prefix bench        # everything on this machine with the stub engine, about a minute
npm run bench --prefix bench -- help
```

The stub engine is not a model. It answers from the answer key with simulated timing, so its numbers test the harness
and say nothing about a real model or GPU.

## Measure a set-up

```sh
cd bench
npm run bench -- run --url http://127.0.0.1:8000 --model Qwen/Qwen3-8B --suffix /no_think \
  --trace burst --cache cold --usd-per-hour 0.40 --metrics-url http://127.0.0.1:8000/metrics \
  --pin engine=vllm --pin version=0.x --pin hardware="1x RTX 4090" --pin quantization=int8 --pin prefix-cache=on \
  --out out/a.json

# change one setting, run it again, then:
npm run bench -- compare out/a.json out/b.json
```

Through the gateway: `--target gateway --url https://... --model qwen/qwen3-8b`, with the API key in `CUSP_API_KEY`, and
`--only NAME` to measure one provider. The gateway allows 120 requests a minute per key. `burst` goes over that, and the
report says so when requests hit the limit.

`compare` refuses two runs when the traffic differs, and when more than one setting changed. Comparing two runs of an
unchanged set-up shows how much the results move by themselves; do that before trusting a small difference. A p95 is
judged only when at least 100 requests finished in both runs. Tune on
`hour` and `burst`, then check the final choice once on `holdout`, whose questions appear in no other trace.

## The traffic

| Trace | What it is |
|---|---|
| `hour` | An ordinary hour: steady arrivals, with some agent jobs that send 12 calls at once |
| `burst` | A minute of normal traffic, 30 seconds of heavy traffic, then recovery |
| `smoke` | 20 seconds of everything, for CI |
| `holdout` | Questions kept out of the other traces |

Most requests start with one of three policy documents or all of them together, so prefix caching matters as it does in
service. `--cache cold` starts with nothing cached, `warm` sends each document once before the clock starts, and `none`
makes every prompt unique. Requests go out at their time in the trace whether or not earlier ones have finished.

`data/quality.v1.json` holds 59 questions with known answers, 21 of them on exceptions in the documents. Code grades
them; no model does. If the set changes, give it a new version: runs on different sets cannot be compared.

## Fields

A request **passes** when it finishes, its answer is correct, and it meets the latency targets. **Goodput** is passing
replies per second. The first two targets (first token within 3 s, 100 ms mean gap) are the ones the reputation score
uses; the third is the last token within 15 s. Timeouts are counted, never averaged into latency.

| Field | Meaning | Source |
|---|---|---|
| `client.ttftMs` | Request sent to first output token | client |
| `client.meanGapMs` | (last token − first token) ÷ (output tokens − 1) | client |
| `client.p95GapMs`, `maxGapMs` | Waits between arrivals. The node sends tokens in small batches, so through the gateway these are waits between batches | client |
| `client.lastTokenMs` | Request sent to last output token | client |
| `node.ttftMs`, `latencyMs` | The node's own measurement | signed receipt |
| `gateway.queueMs`, `ttftMs`, `totalMs` | The gateway's own clock, which neither side can set | `GET /v1/generation` |
| `node.queueMs`, `prefillMs`, `decodeMs` | Where the time went inside the engine | the engine's `timings`: llama.cpp sends the last two, the stub all three |
| `tokens.prompt`, `cached`, `completion` | Tokens read, read from cache, and written | usage, checked against the receipt at the gateway |
| `billedMicro` | What the buyer paid, in millionths of a (test) USDC | gateway |
| `receiptOk` | The receipt and the gateway's countersignature check out against this reply | checked here |
| `engine.peakKvUse`, `peakWaiting` | Peak share of the KV cache in use, longest queue | vLLM, SGLang or stub metrics; llama-server documents no KV gauge |

A value nobody reported is `null` in the run file and "not reported" in the report.
