# @cusp/node

The CUSP provider node. It puts a local inference engine on the CUSP marketplace over one outbound WebSocket, so no
open port, domain or tunnel is needed. For each request it signs a receipt v1 with the engine's own usage, and it
keeps the leg-2 vouchers the gateway pays it with.

Devnet only. Nothing here moves real money.

```
cusp-node init     generate keys, detect the engine and its models, map them to CUSP models, estimate capacity
cusp-node start    connect to the gateway and serve requests; config changes are taken while it runs
cusp-node restart  restart the running node after its requests in flight finish
cusp-node status   connection, models, in-flight requests, today's requests and earnings
cusp-node earnings leg-2 vouchers received from the gateway (--chain compares them with the channel accounts)
cusp-node settle   settle and distribute the latest leg-2 vouchers on devnet
cusp-node withdraw send the test USDC from the provider authority to your own wallet
cusp-node register register on the CUSP program (devnet): stake, this node's receipt key, an offer per model
cusp-node offer    re-price (a new offer version) or close offers
cusp-node checks   admission and canary results from the verifier, with what to fix
cusp-node login    use an existing Solana wallet as the provider authority
cusp-node plan     the memory math for this machine and the engine launch line, efficiency features on
cusp-node bench    concurrency ramp: advertised capacity from measured throughput and gaps; --spec for speculation
```

## Quick start

```sh
# 1. Run an engine with stream usage. For example llama.cpp with a GGUF from the catalogue:
llama-server -m Qwen3-8B-Q4_K_M.gguf --jinja -np 4 --port 8080

# 2. From a source checkout, install the node's own dependencies once (from the repository root)
npm ci --prefix sdk && npm ci --prefix node

# 3. Set up the node (keys go in ~/.cusp/node/, mode 0600)
npx tsx src/cli.ts init --api https://api.cusp.fi

# 4. Serve
npx tsx src/cli.ts start
```

The node pins `@solana/web3.js` 1.x. The site at the repository root uses 3.x, so skipping step 2 would pick up the
wrong copy. Chain commands check for this and say to run `npm ci --prefix node`. Set `CUSP_DEBUG=1` to print the
stack of an error.

`npm run build` bundles the CLI into one file, `dist/cusp-node.mjs`. It is about 4.2 MB, most of it the Solana client
that `settle` loads on demand, and needs nothing installed beside Node 22.
`bin/cusp-node.mjs` runs the bundle if it exists, and otherwise runs the TypeScript source.

## What `init` does

1. Detects the machine and derives the receipt's `gpuClass`, for example `apple-m4-pro-24gb` or `rtx-3090-24gb`.
2. Creates `receipt-key.json`, a Solana CLI keypair file.
   - The node signs hellos and receipts with this key.
   - Each machine needs its own key.
3. Sets the provider authority:
   - with `--provider <pubkey>`, your own wallet, so the authority key can stay off this machine;
   - with `--authority <file>`, a keypair file you already have;
   - otherwise it generates `authority.json`. Back that file up.
4. Finds the engine.
   - It probes Ollama (:11434), llama.cpp (:8080), vLLM (:8000), SGLang (:30000) and LM Studio (:1234).
   - `--engine-url` with `--engine <kind>` picks one explicitly. That includes `mlx` and any `openai-compatible`
     server.
5. Maps each local model to a CUSP model id and a pinned manifest from the gateway's `GET /v1/models`. It matches:
   - by weights file name (llama.cpp, SGLang);
   - by Hugging Face repo (vLLM, SGLang, LM Studio);
   - by an `hf.co/<repo>:<quant>` Ollama name.

   You can map anything else yourself:
   - `--map <engine-model>=<cusp-id>[@<manifestRoot>]`;
   - `--map <engine-model>=hf:<repo>[:<file>]`, which pins the build straight from the Hub through
     `gateway/src/registry/`.

   A model that matches nothing is not announced. A different quantization is a different manifest, so a Q3 file
   never passes as Q4.
6. Checks the weights, only with `--verify-weights`. It re-pins the build from the Hub at its commit (weights are
   not downloaded) and compares the local file's SHA-256 with the pinned one.
7. Sets the capacity:
   - the engine's own parallel slots when it reports them (llama.cpp `total_slots`);
   - otherwise an estimate for the engine and hardware;
   - `--capacity` overrides both.

## Engines

Every engine is served through its standard chat-completions API (`/v1/chat/completions`) with `stream_options.include_usage`, so
the receipt carries the engine's own token counts. The engines differ in how the node recognises them and reads their
models:

| Engine | Recognised by | Models and version from | Auto-mapped by |
|---|---|---|---|
| llama.cpp `llama-server` | `/props` `build_info` | `/props` (weights path, slots, context), `/v1/models` | weights file name |
| Ollama (0.5 or later) | `/api/version` | `/api/tags`, `/api/show` (context, tool support) | `hf.co/<repo>:<quant>` names. Library tags such as `qwen3:8b` need `--map` |
| vLLM | `/version` and `owned_by: vllm` | `/v1/models` (`root`, `max_model_len`) | Hub repo |
| SGLang | `/get_server_info` | `model_path`, `max_running_requests` | Hub repo |
| LM Studio | `/api/v0/models` | type, quantization, loaded context, `tool_use` | `--map`. A Q4_K_M build is matched only to a GGUF manifest of that quant |
| MLX `mlx_lm.server` | `--engine mlx` | `/v1/models` | `--map <name>=hf:<repo>` |
| Anything else | `--engine openai-compatible` | `/v1/models` | `--map` |

Tools, `tool_choice` and `response_format` (JSON mode and JSON schema) pass through to the engine unchanged. The
node relays the engine's chunks byte for byte. If the engine answers 404 for a model, the node reports
`model_not_loaded`, which is retryable on another node.

## What `start` does

- Dials `wss://<api>/v1/node/connect?signer=<receipt key>` with subprotocol `cusp-node.v1`. Every attempt sends a
  freshly signed `hello` (docs/spec.md section 5).
- Serves `req` frames:
  - forwards the gateway's body to the engine, with the engine's model name and with unset fields dropped;
  - relays raw chunks in `chunks` frames, at most 16 chunks or 50 ms per frame;
  - ends with `done` and a signed receipt.
- Builds the receipt:
  - usage is the engine's own (`prompt_tokens`, `completion_tokens`, `cached_tokens`, `reasoning_tokens`);
  - the response hash is over the assembled message, built exactly as the gateway builds it;
  - the request hash covers the body as the gateway sent it, including the seed the gateway assigned.
- Turns refusals into `error` frames, retryable only while no chunk has been relayed:
  - `node_busy` at capacity;
  - `model_not_served`;
  - `engine_bad_request` (4xx: another node would refuse it too);
  - `engine_error` and `engine_unreachable`;
  - `engine_no_usage`, because the node signs no receipt without the engine's usage;
  - `deadline` after `deadlineMs`;
  - `cancelled`.
- Handles `cancel` and dropped links. `cancel` aborts the engine request, which frees the slot. If the link drops,
  every in-flight request is aborted, and the gateway fails them over.
- Keeps the link alive:
  - sends `ping` every half `heartbeatMs`;
  - redials when the gateway goes silent;
  - reconnects with jittered exponential backoff (0.5 s up to 30 s).
- Watches the engine every 30 s. If the engine stops answering, it withdraws the models with a `status` frame, so
  the gateway stops routing here.
- Keeps leg-2 vouchers in `vouchers.json`, only when:
  - they are signed by the gateway key from `welcome`;
  - they never go backwards.
- Serves a local status server on `127.0.0.1:7470` (`--status-port`, 0 disables it):
  - `/health`, `/status`;
  - `/v1/models`;
  - `/.well-known/cusp-node.json`.

## Fast and cheap serving: `plan`, `bench`, replicas, metrics

**`cusp-node plan` shows the memory math.** It covers every catalogue build whose architecture it knows. It picks
the largest model that fits at least two streams, then the best quantization tier. It prints the launch command for
your engine.

```
→ qwen/qwen3-8b Q4_K_M (Qwen/Qwen3-8B-GGUF Qwen3-8B-Q4_K_M.gguf): 8 streams
    weights      8.19B parameters × 4.85 bits (Q4_K_M) / 8 = 4.97 GB
    KV / token   2 × 36 layers × 8 KV heads × 128 dims × 2 B (bf16) = 147,456 B
    memory       24.0 GB unified memory × 0.7 usable = 16.8 GB
    KV budget    16.8 GB − weights 4.97 GB − runtime 1.00 GB = 10.8 GB, 10 % kept free → 9.75 GB
    fits         66,130 tokens of KV → 8 streams × 8,192 context (1.21 GB each)
```

The launch line turns on whatever the engine supports:

- continuous batching;
- chunked prefill;
- prefix caching (PagedAttention, RadixAttention, llama.cpp slot caches with `--cache-reuse`);
- FlashAttention.

It also enables the tool-call and reasoning parsers for the model family.

To plan a machine you are about to rent, pass `--gpu "RTX 4090:24"` (repeatable), `--ram`, `--unified` or
`--nvlink`. `init` prints the same math for the models it maps. On vLLM or SGLang, which do not report slots, the
math sets the capacity.

**Multi-GPU machines.** If the model fits on one GPU, `plan` launches one engine per GPU, and
`init --engine-url A --engine-url B …` serves them as one node. Each request goes to the replica with the fewest in
flight. If a replica dies, the node routes around it and advertises proportionally less capacity.

Tensor parallelism is used only when the model does not fit on one GPU, and the plan warns when the GPUs are linked
over PCIe. Mixture-of-experts models add expert parallelism.

**`cusp-node bench` runs a concurrency ramp against the engine.** It runs 1, 2, 4, 8 … streams and records output
tokens per second, TTFT p95 and the worst per-request p95 gap at each step. It stops at:

- the first step that breaks the SLO (defaults: TTFT p95 ≤ 2 s, gap p95 ≤ 150 ms);
- an error;
- a step where throughput stops growing.

The last step inside the SLO is the capacity. `--apply` writes it, and `init --bench` runs the ramp during setup.

`bench --spec <url>` compares a speculative-decoding engine with the plain one, one request at a time, on final
tokens per second including the draft's time. It recommends speculation only at +10 % or more. `plan` prints the
speculative variant of the launch line, and the break-even acceptance rate comes from (1 − α^(k+1)) / ((1 − α)(k·c + 1)).

**Every request is measured:**

- TTFT;
- mean, p95 and maximum inter-chunk gap;
- decode tokens per second;
- prompt tokens split into prefix-cache hits and prefill.

TTFT and cache hits are in the signed receipt. When the engine reports its own timings (llama.cpp's `timings`), the
receipt also splits TTFT into two optional parts:

- `prefillMs`: the engine's prompt time.
- `queueMs`: what is left before the first decode step, which is waiting for a slot plus the local hop.

Engines without timings leave both fields out, and their receipts hash as before. The other numbers ride on the `done` frame as an unsigned `metrics`
object, for routing. A rolling window over the last 500 requests gives TTFT p50/p95, gap p95, decode speed, the
cache-hit ratio and goodput: the share of all requests, failed ones included, that succeeded within the SLO.

**Engine load gauges.** For vLLM, SGLang and llama.cpp (started with `--metrics`), the node reads the engine's own
Prometheus `/metrics` every 10 seconds:

- requests running;
- requests waiting inside the engine;
- KV cache in use, from 0 to 1.

Status frames carry these as the unsigned `StatusFrame.stats`, sent when the engine reports both counts (current
llama.cpp builds report no KV figure, so `kvUsage` is null). When they change, the node sends a fresh status, so the
gateway can steer away from a full cache or a growing queue. Ollama, LM Studio and mlx_lm export no metrics, so they
send no stats.

`status` and the local `/status` JSON show the window. For Prometheus, `start --health-port N` serves `/metrics`,
`/healthz` and `/readyz` on 127.0.0.1; set `CUSP_HEALTH_HOST=0.0.0.0` to let other machines reach them. `/metrics` includes the window (gap p95, decode speed, cache-hit ratio, goodput) and the
engine gauges (running, waiting, KV use).

## Stopping: graceful drain

On the first SIGINT or SIGTERM, `start` drains:

1. It withdraws every model and advertises capacity 0, so the gateway routes nothing new to the node.
2. It refuses anything still in transit with `503 node_draining`, which is retryable, so the gateway fails it over.
3. It waits up to `--drain-timeout` seconds (default 30) for in-flight requests to finish, then disconnects.

A second signal stops at once. systemd's `TimeoutStopSec` and Docker's `--stop-timeout` should exceed the drain
timeout.

## On chain: `register` and `offer`

```
cusp-node register --stake 10 --price-in 0.10 --price-out 0.30 --price-cached 0.05
cusp-node offer --price-in 0.12 --price-out 0.35          # a new offer version for every served model
cusp-node offer --model qwen/qwen3-8b --close
```

`register` sends only what is missing. The transactions come from `sdk/src/provider-tx.ts`, which the dashboard uses too:

1. `register_provider` with the stake. On devnet the stake is the program's test USDC, at least the minimum stake.
2. `add_receipt_key` for this node's key, which the authority and the receipt key both sign.
3. `upsert_offer` for every served model. An offer records:
   - prices per 1M input, output and cached tokens;
   - context length and max output;
   - the quantization tier of the build;
   - capability flags (streaming, tools, JSON, reasoning).

Running `register` again only refreshes the offers.

A served build the program does not know is refused. `--register-models` registers it first, from its pinned
Hugging Face manifest, which must hash to the catalogue's root.

If the node holds only a `login --pubkey` wallet, both commands print base64 transactions, already signed by the
receipt key where needed, for the wallet to sign. Both check that the RPC is devnet before sending anything.

It is easier to do this in the browser. `cusp-node status` and `register` print a link to "Next steps" on
cusp.fi/app/provider, where you fund the wallet, register and post prices with the wallet itself. Your running node
signs its part when the page asks, through the gateway. It signs only its own registration: the wallet it is linked to,
its own receipt key and offers, and nothing else (`src/cosign.ts`). Re-pricing and closing offers are on the Nodes page.
You can also paste the printed transactions there. They expire in about a minute.

Stake on the program, in test USDC on devnet:

```
cusp-node stake add 5          # from the authority's token account into the stake vault
cusp-node stake unstake 5      # starts unbonding (7 days on devnet)
cusp-node stake withdraw       # pays out what has finished unbonding; refused before then, with the date
```

`cusp-node login --keypair wallet.json --register --price-in 0.10 --price-out 0.30` links the wallet and registers in
one step.

`cusp-node status --chain` shows the provider account and each offer as the program holds them: status, stake,
whether this node's receipt key is registered, and prices.

`test/live/journey-localnet.ts` runs the whole journey on a throwaway local validator, through the real CLI and a
stub engine: init, register, `status --chain`, admission, paid requests with leg-2 vouchers, settle, withdraw and
unstake. The validator loads the CUSP v2 binary dumped from devnet (with a local upgrade authority, so the test can
run `init_config`) and the pinned mainnet payment-channels binary. CI runs it on every change (`.github/workflows/node.yml`).
It needs no secrets and sends nothing to devnet or mainnet.

`test/live/e2e-devnet.ts` continues from there on devnet: it opens a leg-2 channel to the provider in the program's test
USDC, serves paid requests through a gateway stand-in that checks each receipt and signs vouchers at the on-chain
offer prices, then runs `cusp-node settle --cluster devnet` and `cusp-node withdraw`.

`test/live/register-devnet.ts` is the devnet proof. It funds a throwaway authority, sets up a node against a fake
engine mapped to the program's test model entry, registers and re-prices through the CLI, and reads the accounts back.

## Admission and canaries: `checks`

The verifier runs admission on every new endpoint:

- health and the offer;
- streaming and non-streaming receipts;
- 12 canaries against the reference band;
- token parity;
- tool calls and JSON mode;
- throughput at the declared capacity.

After admission it keeps buying canaries that look like ordinary traffic. An unregistered provider gets canaries
only, so you see the results before you stake.

The node fetches its results from `GET /v1/node/admission`, signed by the receipt key, when it connects and every 10
minutes. `status` shows one line per model. `cusp-node checks` lists every check, with the verifier's detail and a fix
for the usual causes:

```
FAIL  qwen/qwen3-8b (manifest 1234edc75ddd…)
  ok    streaming answer and receipt: receipt verifies against the relayed bytes
  FAIL  canary band: 3/12 inside the reference band (p honest = 1.00e-5)
        fix: answers drift from the reference for this manifest: check the weights (cusp-node init --verify-weights), …
```

## Your wallet: `login`

By default `init` generates `authority.json` as the provider authority.

- To use a wallet you already have, run `cusp-node login --keypair ~/.config/solana/id.json`. The node can then
  register, settle and withdraw.
- Or run `cusp-node login --pubkey <wallet>`. The node only serves, and you sign register and withdraw from the wallet
  itself.

The receipt key stays on the node either way. After switching authority, register the receipt key under the new one.

## Getting paid: `earnings`, `settle` and `withdraw`

The gateway pays each provider through a Solana Foundation payment channel that CUSP funds (leg 2, docs/spec.md
section 7):

- payee: your provider authority;
- authorized signer: the gateway's router key.

After each response that passes the deterministic checks, the gateway signs your next cumulative voucher (usage ×
your offer price). The node keeps the latest voucher per channel.

`cusp-node settle` sends one transaction per channel: the Ed25519 voucher check, `settle`, then `distribute`. Both are
permissionless, so you settle whenever you like and pay the fee yourself. The transaction:

- creates your token account if it is missing;
- refuses a channel that pays anyone else;
- refuses a voucher above the deposit;
- refuses any cluster whose genesis hash is mainnet's.

`cusp-node withdraw --to <wallet> [--amount 1.5]` sends test USDC from the provider authority's token account to
another wallet. By default it sends the whole balance of the gateway's leg-2 mint.

`test/live/settle-localnet.ts` runs the whole leg on a local validator with the program's sha-pinned mainnet binary.
It opens a leg-2 channel, serves requests, signs vouchers from the receipts' usage, runs `cusp-node settle`, and checks
that the provider's token balance equals the last voucher, then withdraws it to a separate wallet.

## Files in `~/.cusp/node/` (or `$CUSP_NODE_HOME`, `--home`)

| File | What |
|---|---|
| `config.json` | API, provider, engine, models and capacity. Holds no secrets |
| `receipt-key.json` | Receipt key (0600) |
| `authority.json` | Provider authority, only when `init` generated it (0600). Back it up |
| `state.json` | Live status written by `start` |
| `vouchers.json` | Latest leg-2 voucher per channel |

## Tests

```sh
npm test          # unit tests, then the node end to end against test/mock-gateway.ts and test/fake-engine.ts
npm run typecheck
```

The tests cover these files:

- `test/mock-gateway.ts` is the gateway side of the protocol. It checks hellos, sends `welcome`, `req`, `cancel`
  and `voucher` frames, and checks every receipt with the gateway's own stream assembler and `verifyReceiptV1`. Run
  it on its own with `npx tsx test/mock-gateway.ts --port 18790`.
- `test/fake-engine.ts` is a deterministic llama.cpp-shaped engine. It records when a client aborts a stream.
