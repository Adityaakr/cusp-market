#!/usr/bin/env bash
# One container that runs vLLM and cusp-node together, for clouds that rent a single container per GPU
# (Runpod, Vast.ai, io.net, Modal, Akash) and for Kubernetes.
#
# It sets the node up before the model has loaded, so the gateway sees "loading" within seconds and routes nothing
# here until vLLM answers. Both programs are restarted if they crash. On SIGTERM the node drains first, then vLLM stops.
#
# Settings (environment):
#   CUSP_PROVIDER       required: your provider wallet's public key. Never put the wallet's private key here.
#   CUSP_RECEIPT_KEY    the node's receipt key, a 64-number JSON array (secret). Without it a key is created in the data
#                       directory, and is lost with the disk.
#   CUSP_RECEIPT_KEY_FILE   the same, read from a file (a mounted Kubernetes secret)
#   VLLM_MODEL          required: Hugging Face repo to serve, one of the catalogue's pinned builds
#   VLLM_REVISION       required: the pinned commit
#   VLLM_MAX_MODEL_LEN  32768    VLLM_GPU_MEMORY_UTILIZATION  0.90    VLLM_TENSOR_PARALLEL  1    VLLM_TOOL_PARSER  none
#   VLLM_EXTRA_ARGS     more vLLM arguments, split on spaces
#   HF_TOKEN            only for gated models (secret)
#   CUSP_CAPACITY       requests at once (default: the node's estimate)
#   CUSP_API            gateway base URL (default: the node's built-in devnet gateway)
#   CUSP_DATA           /data: keys, vouchers and the model cache. Put a persistent disk here.
#   CUSP_HEALTH_PORT    8080: /healthz, /readyz and /metrics
#   CUSP_DRAIN_SECONDS  30
#   CUSP_MAX_CRASHES    5: exit after this many quick vLLM crashes in a row, so a broken setup is visible
set -uo pipefail

CUSP_BOOT_AT="$(date +%s)000"
DATA="${CUSP_DATA:-/data}"
export CUSP_BOOT_AT
export CUSP_NODE_HOME="$DATA/node"
export HF_HOME="${HF_HOME:-$DATA/huggingface}"
export VLLM_CACHE_ROOT="${VLLM_CACHE_ROOT:-$DATA/vllm}"
export CUSP_HEALTH_PORT="${CUSP_HEALTH_PORT:-8080}"
ENGINE_PORT="${VLLM_PORT_INTERNAL:-8000}"
ENGINE_URL="http://127.0.0.1:$ENGINE_PORT"
DRAIN="${CUSP_DRAIN_SECONDS:-30}"
MAX_CRASHES="${CUSP_MAX_CRASHES:-5}"
CONTEXT="${VLLM_MAX_MODEL_LEN:-32768}"
# VLLM_PORT means something else to vLLM (its internal ports), so it must not leak through.
unset VLLM_PORT

log() { printf '%s cusp-gpu-node: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "$*"; exit 64; }

[ -n "${CUSP_PROVIDER:-}" ] || die "set CUSP_PROVIDER to your provider wallet's public key"
[ -n "${VLLM_MODEL:-}" ] || die "set VLLM_MODEL to a catalogue build, for example Qwen/Qwen3-8B"
[ -n "${VLLM_REVISION:-}" ] || die "set VLLM_REVISION to the pinned commit: receipts name exact weights"

umask 077
mkdir -p "$CUSP_NODE_HOME" "$HF_HOME" "$VLLM_CACHE_ROOT" || die "cannot write to $DATA"

if [ -n "${CUSP_RECEIPT_KEY_FILE:-}" ]; then
  [ -r "$CUSP_RECEIPT_KEY_FILE" ] || die "cannot read CUSP_RECEIPT_KEY_FILE $CUSP_RECEIPT_KEY_FILE"
  CUSP_RECEIPT_KEY="$(cat "$CUSP_RECEIPT_KEY_FILE")"
fi
if [ -n "${CUSP_RECEIPT_KEY:-}" ]; then
  printf '%s' "$CUSP_RECEIPT_KEY" >"$CUSP_NODE_HOME/receipt-key.json"
fi
# The engine and anything it loads must not inherit the key.
unset CUSP_RECEIPT_KEY

set_up_node() {
  set -- init --engine vllm --engine-url "$ENGINE_URL" --expect "$VLLM_MODEL" --context "$CONTEXT" --provider "$CUSP_PROVIDER"
  if [ -n "${CUSP_API:-}" ]; then set -- "$@" --api "$CUSP_API"; fi
  if [ -n "${CUSP_CAPACITY:-}" ]; then set -- "$@" --capacity "$CUSP_CAPACITY"; fi
  if [ -f "$CUSP_NODE_HOME/config.json" ]; then set -- "$@" --force; fi
  # The gateway's catalogue is fetched here; ride out a short outage instead of ending a paid machine.
  local try
  for try in 1 2 3 4 5; do
    if cusp-node "$@"; then return 0; fi
    log "node setup failed (attempt $try of 5)"
    sleep $((try * 3))
  done
  return 1
}

VLLM_ARGS=(serve "$VLLM_MODEL" --revision "$VLLM_REVISION" --served-model-name "$VLLM_MODEL" --host 127.0.0.1 --port "$ENGINE_PORT"
  --max-model-len "$CONTEXT" --gpu-memory-utilization "${VLLM_GPU_MEMORY_UTILIZATION:-0.90}" --tensor-parallel-size "${VLLM_TENSOR_PARALLEL:-1}")
if [ -n "${VLLM_TOOL_PARSER:-}" ]; then VLLM_ARGS+=(--enable-auto-tool-choice --tool-call-parser "$VLLM_TOOL_PARSER"); fi
if [ -n "${VLLM_EXTRA_ARGS:-}" ]; then
  read -r -a extra <<<"$VLLM_EXTRA_ARGS"
  VLLM_ARGS+=("${extra[@]}")
fi

# The image's CUDA can be newer than the host's driver. NVIDIA's compatibility libraries bridge that on datacenter
# GPUs (not on GeForce cards), and vLLM's image ships them behind this switch.
if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader 2>/dev/null | while read -r line; do log "GPU: $line"; done
  host_cuda="$(nvidia-smi 2>/dev/null | sed -n 's/.*CUDA Version: *\([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -1)"
  image_cuda="$(printf '%s' "${CUDA_VERSION:-}" | cut -d. -f1,2)"
  if [ -n "$host_cuda" ] && [ -n "$image_cuda" ] && [ "$host_cuda" != "$image_cuda" ] && [ "$(printf '%s\n%s\n' "$host_cuda" "$image_cuda" | sort -V | head -1)" = "$host_cuda" ]; then
    log "the driver supports CUDA $host_cuda and this image uses $image_cuda: turning on CUDA compatibility"
    export VLLM_ENABLE_CUDA_COMPATIBILITY=1
  fi
else
  log "nvidia-smi is not available in this container: was it started with a GPU?"
fi

vllm_pid=""
node_pid=""
vllm_started=0
node_started=0
vllm_crashes=0
node_crashes=0
vllm_at=0
node_at=0
stopping=0

start_vllm() { vllm "${VLLM_ARGS[@]}" & vllm_pid=$!; vllm_started=$SECONDS; vllm_at=0; log "vLLM started (pid $vllm_pid): $VLLM_MODEL"; }
start_node() { cusp-node start --drain-timeout "$DRAIN" & node_pid=$!; node_started=$SECONDS; node_at=0; log "cusp-node started (pid $node_pid)"; }

# Seconds to wait before restart number $1: 2, 4, 8 … 60.
backoff() { local s=$((1 << ($1 < 6 ? $1 : 6))); echo $((s < 60 ? s : 60)); }

stop_all() {
  [ "$stopping" = 0 ] || return
  stopping=1
  log "stopping: draining requests for up to $DRAIN s"
  if [ -n "$node_pid" ]; then kill -TERM "$node_pid" 2>/dev/null; while kill -0 "$node_pid" 2>/dev/null; do wait "$node_pid"; done; fi
  if [ -n "$vllm_pid" ]; then
    kill -TERM "$vllm_pid" 2>/dev/null
    local i
    for i in $(seq 1 20); do kill -0 "$vllm_pid" 2>/dev/null || break; [ "$i" = 20 ] && kill -KILL "$vllm_pid" 2>/dev/null; sleep 0.5; done
  fi
  log "stopped"
  exit 0
}
trap stop_all TERM INT

start_vllm
set_up_node || { kill -TERM "$vllm_pid" 2>/dev/null; die "could not set the node up; see the lines above"; }
start_node

while :; do
  if [ -n "$vllm_pid" ] && ! kill -0 "$vllm_pid" 2>/dev/null; then
    wait "$vllm_pid"; code=$?
    vllm_pid=""
    # A run of 10 minutes means the setup works; only quick crashes count towards giving up.
    if [ $((SECONDS - vllm_started)) -gt 600 ]; then vllm_crashes=0; fi
    vllm_crashes=$((vllm_crashes + 1))
    if [ "$vllm_crashes" -ge "$MAX_CRASHES" ]; then
      log "vLLM crashed $vllm_crashes times in a row (last exit code $code); giving up. Most often the model does not fit this GPU: lower VLLM_MAX_MODEL_LEN or rent a larger one."
      [ -n "$node_pid" ] && kill -TERM "$node_pid" 2>/dev/null && wait "$node_pid"
      exit 1
    fi
    delay=$(backoff "$vllm_crashes")
    vllm_at=$((SECONDS + delay))
    log "vLLM exited with code $code; restarting in $delay s"
  fi
  if [ -n "$node_pid" ] && ! kill -0 "$node_pid" 2>/dev/null; then
    wait "$node_pid"; code=$?
    node_pid=""
    if [ $((SECONDS - node_started)) -gt 600 ]; then node_crashes=0; fi
    node_crashes=$((node_crashes + 1))
    delay=$(backoff "$node_crashes")
    node_at=$((SECONDS + delay))
    log "cusp-node exited with code $code; restarting in $delay s"
  fi
  if [ -z "$vllm_pid" ] && [ "$SECONDS" -ge "$vllm_at" ]; then start_vllm; fi
  if [ -z "$node_pid" ] && [ "$SECONDS" -ge "$node_at" ]; then start_node; fi
  # `wait` on the sleep lets a signal interrupt it at once.
  sleep 1 & wait $!
done
