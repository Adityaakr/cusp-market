#!/bin/sh
# Pick the right compose file for this machine and start the node.
#
#   sh node/docker/up.sh                 # detect: NVIDIA with the container toolkit → vLLM, else Ollama on CPU
#   sh node/docker/up.sh cpu|nvidia      # force one
#   sh node/docker/up.sh --sglang        # on NVIDIA, SGLang instead of vLLM (compose.nvidia-sglang.yml)
#   sh node/docker/up.sh --print         # only say what it would run
#
# Without a .env next to the compose files it sizes the model to the machine (same table as `cusp-node quickstart`).
set -eu

DIR="$(cd "$(dirname "$0")" && pwd)"
mode="auto"
print=0
engine=vllm
for a in "$@"; do
  case "$a" in
    cpu | nvidia) mode="$a" ;;
    --sglang) engine=sglang ;;
    --print) print=1 ;;
    *) echo "usage: up.sh [cpu|nvidia] [--sglang] [--print]" >&2; exit 2 ;;
  esac
done

has_nvidia_docker() {
  command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1 || return 1
  docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q nvidia && return 0
  # CDI-only setups (newer toolkits) show no runtime entry; trust nvidia-ctk being present.
  command -v nvidia-ctk >/dev/null 2>&1
}

vram_gib() {
  nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | awk '{s+=$1} END {printf "%d", s/1024}'
}

ram_gib() {
  if [ -r /proc/meminfo ]; then awk '/MemTotal/ {printf "%d", $2/1048576}' /proc/meminfo
  else sysctl -n hw.memsize 2>/dev/null | awk '{printf "%d", $1/1073741824}'
  fi
}

if [ "$mode" = auto ]; then
  if has_nvidia_docker; then mode=nvidia; else mode=cpu; fi
fi

if [ ! -f "$DIR/.env" ]; then
  if [ "$mode" = nvidia ] && [ "$engine" = sglang ]; then
    v="$(vram_gib)"
    # SGLang serves the Qwen3 8B bf16 and gpt-oss 20B builds (needs as for vLLM: 22 and 20 GiB).
    if [ "$v" -ge 22 ]; then export SGLANG_MODEL=Qwen/Qwen3-8B SGLANG_REVISION=b968826d9c46dd6066d109eabc6255188de91218 MODEL=qwen/qwen3-8b
    elif [ "$v" -ge 20 ]; then export SGLANG_MODEL=openai/gpt-oss-20b SGLANG_REVISION=6cee5e81ee83917806bbde320786a8fb61efebee SGLANG_TOOL_PARSER=gpt-oss SGLANG_REASONING_PARSER=gpt-oss MODEL=openai/gpt-oss-20b
    else echo "only ${v} GiB of VRAM: too small for the SGLang builds; using Ollama" >&2; mode=cpu
    fi
  elif [ "$mode" = nvidia ]; then
    v="$(vram_gib)"
    # Pinned catalogue builds (node/install/src/models.ts). vLLM needs (GiB): Gemma 4 26B A4B bf16 60, Qwen3 8B bf16 22,
    # gpt-oss 20B 20.
    if [ "$v" -ge 60 ]; then export VLLM_MODEL=google/gemma-4-26b-a4b-it VLLM_REVISION=4d7ae4984b7db7de8f8457170b3f1a419ee76d52 MODEL=google/gemma-4-26b-a4b-it
    elif [ "$v" -ge 22 ]; then export VLLM_MODEL=Qwen/Qwen3-8B VLLM_REVISION=b968826d9c46dd6066d109eabc6255188de91218 MODEL=qwen/qwen3-8b
    elif [ "$v" -ge 20 ]; then export VLLM_MODEL=openai/gpt-oss-20b VLLM_REVISION=6cee5e81ee83917806bbde320786a8fb61efebee VLLM_TOOL_PARSER=openai MODEL=openai/gpt-oss-20b
    else echo "only ${v} GiB of VRAM: too small for the vLLM builds; using Ollama" >&2; mode=cpu
    fi
  fi
  if [ "$mode" = cpu ]; then
    m="$(( $(ram_gib) * 6 / 10 ))"
    # Pinned GGUF builds. Ollama needs (GiB): gpt-oss 20B MXFP4 16, Qwen3 8B Q4_K_M 8.
    if [ "$m" -ge 16 ]; then export OLLAMA_MODEL=hf.co/ggml-org/gpt-oss-20b-GGUF:MXFP4 MODEL=openai/gpt-oss-20b
    elif [ "$m" -ge 8 ]; then export OLLAMA_MODEL=hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M MODEL=qwen/qwen3-8b
    else echo "this machine has ${m} GiB for a model; the smallest pinned build (Qwen3 8B Q4_K_M) needs 8" >&2; exit 1
    fi
  fi
fi

file="$DIR/compose.$mode.yml"
if [ "$mode" = nvidia ] && [ "$engine" = sglang ]; then file="$DIR/compose.nvidia-sglang.yml"; fi
echo "mode: $mode  model: ${MODEL:-from .env}  compose: $file"
if [ "$print" = 1 ]; then exit 0; fi
exec docker compose -f "$file" up -d --build
