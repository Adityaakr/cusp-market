# Model registry and metering

## Manifests (`gateway/src/registry/`)

A provider lists a model by naming exactly what it serves. A **manifest** pins one Hugging Face repo at one full commit: every weight shard, the tokenizer files, the chat template and `config.json` (each by SHA-256 and size), plus the licence and its class, the base model and the quantization. Quantization uses OpenRouter's provider-feed enum (`int4` … `bf16`), which suppliers already emit. The registry reads the Hub API only and never downloads weights. Shards and `tokenizer.json` are pinned by the SHA-256 the Hub stores for each LFS or Xet file. Small files are fetched, hashed, and checked against the git blob id in the tree.

Each manifest has two Merkle roots:

- `weightsRoot`, over the weight shards only. This is what a provider's receipts and the on-chain `ModelEntry` weights hash should carry, and what a royalty route is keyed by (SUP 3.7).
- `manifestRoot`, over every pinned file. A changed tokenizer or chat template changes token counts and outputs, so it makes a different manifest.

A leaf is `sha256(0x00 || path || 0x00 || sha256(file))`, with leaves sorted by path. An inner node is `sha256(0x01 || left || right)`, and an odd node carries up unchanged.

```
npx tsx src/registry/cli.ts manifest Qwen/Qwen3-8B@b968826d9c46dd6066d109eabc6255188de91218 --out m.json
npx tsx src/registry/cli.ts manifest Qwen/Qwen3-8B-GGUF --gguf Qwen3-8B-Q4_K_M.gguf     # one GGUF file as the weights
npx tsx src/registry/cli.ts catalogue      # registry/launch-models.json -> registry/launch-catalogue.json
```

`HF_TOKEN` is sent for gated repos if it is set; nothing else leaves the machine. `registry/launch-catalogue.json` pins the 12 entries in `launch-models.json`: the launch catalogue, the SUP 3.4 benchmark models, and the two small models the local measurements use. Five of them carry a custom licence (GLM-5.3, Kimi K3, MiniMax M3 and both Nemotron 3 Ultra builds). Those need a licence review before CUSP lists them.

`claim.ts` parses `cusp.json`, which a developer commits to the model's own repo to claim its royalty route (`{ "schema": "cusp.claim/1", "payout", "royalty_bps" }`). Which claim wins and the royalty ceiling are the open K12 decision, so claim.ts only validates.

## Metering (`gateway/src/metering/`)

- `tokenizer.ts`: a `PinnedTokenizer` loads only the exact bytes its manifest pins (`PinMismatchError` otherwise). It counts with tokenizers.js and renders the model's own chat template with @huggingface/jinja (adding `dict()`, which DeepSeek's template needs), so prompt counts include the template's special tokens.
- `meter.ts`: `meter()` bills the lower of the provider's and the gateway's counts. Completions may carry one extra end token when generation stopped, and none when it hit the length limit. A provider count above the gateway's by more than max(1%, 32 tokens) is flagged as inflation.
- `prefix-cache.ts`: cached prompt tokens are billed at the gateway's own count of the reused prefix (chained block hashes), not the provider's claim.

Parity with the reference implementations and agreement with a real engine (E3) are in [measurements.md](measurements.md).
