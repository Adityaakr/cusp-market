# cusp-node with Docker

Two compose files in `node/docker/`, each with an engine and the node beside it:

| File | Engine | For |
|---|---|---|
| `compose.cpu.yml` | Ollama 0.40.25 (CPU) | Any Linux box or VM, and Docker Desktop on Windows |
| `compose.nvidia.yml` | vLLM v0.35.0 | Linux with NVIDIA GPUs and the NVIDIA Container Toolkit |

The node image (`node/docker/Dockerfile`) holds only the `cusp-node` single-file binary, on Debian slim as a
non-root user. The node dials out to the gateway, so neither file publishes a port.

## Quick start

```sh
git clone https://github.com/Adityaakr/cusp-market && cd cusp-market
sh node/docker/up.sh           # detects an NVIDIA GPU with the toolkit (vLLM), else Ollama on CPU
docker compose -f node/docker/compose.cpu.yml logs -f cusp-node
```

`up.sh` sizes the model to the machine when there is no `node/docker/.env`. To choose yourself:

```sh
cp node/docker/.env.example node/docker/.env    # set CUSP_API and the engine build
docker compose -f node/docker/compose.cpu.yml up -d --build
```

What happens on `up`:

1. The engine starts. For Ollama, a one-shot `ollama-pull` service downloads `OLLAMA_MODEL` into a volume. For
   vLLM, the model downloads into the `hf-cache` volume the first time, which can take minutes.
2. `cusp-node` waits until the engine answers `/v1/models`, runs `cusp-node init` once (and again if you change the
   engine, model or gateway), then `cusp-node start`. `init` matches the engine's model to its pinned manifest:
   keep `OLLAMA_MODEL`, or `VLLM_MODEL` with `VLLM_REVISION`, on a build from the catalogue table in
   [README.md](README.md).
3. The container's health check reports healthy once the node's local status says it is connected to the gateway.

## Registering and other commands

Any `cusp-node` command runs in the container:

```sh
docker compose -f node/docker/compose.cpu.yml exec cusp-node cusp-node status
docker compose -f node/docker/compose.cpu.yml run --rm cusp-node earnings
docker compose -f node/docker/compose.cpu.yml run --rm cusp-node backup --out /data/backup
```

## Keys

Keys live in the `cusp-node` volume, mounted at `/data`. Back them up:

```sh
docker run --rm -v cusp-node_cusp-node:/data -v "$PWD":/out debian:bookworm-slim cp -r /data /out/cusp-node-backup
```

If you remove the volume (`docker compose down -v`), you destroy the provider identity and lose access to its
stake.

## NVIDIA notes

- Check the toolkit first: `docker run --rm --gpus all ubuntu nvidia-smi`.
- `VLLM_MODEL` and `VLLM_REVISION` must name a pinned catalogue build. The default, `Qwen/Qwen3-8B` at its pinned
  commit, needs about 22 GB of VRAM in bf16. `openai/gpt-oss-20b` needs about 20 GB (set `VLLM_TOOL_PARSER=openai`).
  `.env.example` lists both.
- Several GPUs: set `VLLM_TENSOR_PARALLEL` to the GPU count.
- vLLM endpoints can reach the `re-executed` tier, the strongest check ([README.md](README.md#what-is-checked)).
  Keep the default sampling and do not turn on speculative decoding or an fp8 KV cache for a model posted as bf16:
  the receipt must say what you actually run.

## macOS

Containers on macOS cannot use the Apple GPU, so `compose.cpu.yml` runs on the CPU there. Use the native installer
instead: it runs Ollama on Metal.

## Building the image yourself

```sh
docker build -f node/docker/Dockerfile -t cusp-node:local .     # from the repository root
```

The compose files build it locally. The same image is published to the GitHub container registry by
`.github/workflows/node-image.yml`, for linux/amd64 and linux/arm64:

| Tag | What |
|---|---|
| `ghcr.io/adityaakr/cusp-node:<version>`, e.g. `0.1.10` | this image; a published version never changes |
| `ghcr.io/adityaakr/cusp-node:latest` | the newest version that ran on a clean runner after publishing |
| `ghcr.io/adityaakr/cusp-node:<version>-cuda`, `cuda` | the GPU image: vLLM and `cusp-node` in one container ([node/cloud](../../node/cloud/README.md)) |

To use the published image instead of a local build:

```sh
export CUSP_NODE_IMAGE=ghcr.io/adityaakr/cusp-node:0.1.10       # or put it in node/docker/.env
docker compose -f node/docker/compose.cpu.yml pull cusp-node
docker compose -f node/docker/compose.cpu.yml up -d --no-build
```

## SGLang on NVIDIA

`compose.nvidia-sglang.yml` runs SGLang v1.0.1 instead of vLLM, with the same pinned builds (`SGLANG_MODEL` and
`SGLANG_REVISION`; parsers `qwen`/`qwen3` for Qwen3, `gpt-oss`/`gpt-oss` for gpt-oss). SGLang's radix cache reuses
shared prompt prefixes, which suits the agent and multi-turn traffic the gateway keeps on one node.
`sh node/docker/up.sh --sglang` sizes it to the GPU.

## Metrics, health and stopping

The image serves `/metrics` (Prometheus), `/healthz` and `/readyz` on port 8080 inside the container network.
Publish it to scrape from the host, for example `ports: ["127.0.0.1:9464:8080"]` on the `cusp-node` service. On
`docker compose stop` the node stops taking requests and finishes the ones in flight (`CUSP_DRAIN_SECONDS`, default
30; the compose files allow 45 s).

## Stub engine (CI and testing)

`compose.stub.yml` runs the same image against a stub engine that speaks Ollama's API and serves the pinned Qwen3 8B
Q4_K_M name (`node/install/test/stub-engine.mjs`). The node inits, connects and serves deterministic replies with
no model and no GPU, which is what CI and local tests use:

```sh
CUSP_API=http://host.docker.internal:8787 docker compose -f node/docker/compose.stub.yml up -d --build
docker compose -f node/docker/compose.stub.yml ps    # cusp-node turns healthy once the gateway link is connected
```
