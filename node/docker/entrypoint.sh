#!/bin/sh
# Container entrypoint for cusp-node.
#
#   start   wait for the engine, run `cusp-node init` once (again if the engine, model or gateway changes),
#           then `exec cusp-node start`
#   health  the node's local status server reports the gateway connection as connected
#   *       any other cusp-node command, e.g. `docker compose run --rm cusp-node status`
#
# Settings (environment):
#   CUSP_ENGINE_URL     engine base URL, e.g. http://ollama:11434 or http://vllm:8000 (required for start)
#   CUSP_ENGINE_KIND    ollama | vllm | llama.cpp | sglang | lmstudio | mlx | openai-compatible
#   CUSP_ENGINE_MODEL   the engine's model name, used with CUSP_MODEL for an explicit mapping
#   CUSP_MODEL          CUSP model id, e.g. qwen/qwen3-8b (default: init matches the engine's models itself)
#   CUSP_API            gateway base URL (default: the node's built-in gateway)
#   CUSP_ENGINE_WAIT    seconds to wait for the engine (default 1800: vLLM can take minutes to load)
#   CUSP_NODE_HOME      node directory (default /data, a volume)
#   CUSP_DRAIN_SECONDS  on stop, finish in-flight requests for up to this long (default 30); keep the container's
#                       stop timeout above it (compose: stop_grace_period)
#   CUSP_HEALTH_PORT    /metrics, /healthz and /readyz (image default 8080)
set -eu

HOME_DIR="${CUSP_NODE_HOME:-/data}"
MARK="$HOME_DIR/.container-init"
log() { printf '[cusp-entrypoint] %s\n' "$*" >&2; }

engine_ready() {
  curl -fsS --max-time 5 "${CUSP_ENGINE_URL%/}/v1/models" >/dev/null 2>&1
}

wait_engine() {
  [ -n "${CUSP_ENGINE_URL:-}" ] || { log "CUSP_ENGINE_URL is not set"; exit 64; }
  limit="${CUSP_ENGINE_WAIT:-1800}"
  waited=0
  until engine_ready; do
    if [ "$waited" -ge "$limit" ]; then
      log "engine at $CUSP_ENGINE_URL did not answer /v1/models within ${limit}s"
      exit 69
    fi
    [ $((waited % 30)) -eq 0 ] && log "waiting for the engine at $CUSP_ENGINE_URL ($waited s)"
    sleep 5
    waited=$((waited + 5))
  done
  log "engine at $CUSP_ENGINE_URL is up"
}

init_once() {
  want="engine=${CUSP_ENGINE_URL} kind=${CUSP_ENGINE_KIND:-} engine_model=${CUSP_ENGINE_MODEL:-} model=${CUSP_MODEL:-} api=${CUSP_API:-}"
  if [ -f "$MARK" ] && [ "$(cat "$MARK")" = "$want" ]; then
    return
  fi
  set -- init --engine-url "$CUSP_ENGINE_URL"
  if [ -n "${CUSP_ENGINE_KIND:-}" ]; then set -- "$@" --engine "$CUSP_ENGINE_KIND"; fi
  if [ -n "${CUSP_ENGINE_MODEL:-}" ] && [ -n "${CUSP_MODEL:-}" ]; then set -- "$@" --map "$CUSP_ENGINE_MODEL=$CUSP_MODEL"; fi
  if [ -n "${CUSP_API:-}" ]; then set -- "$@" --api "$CUSP_API"; fi
  if [ -f "$HOME_DIR/config.json" ]; then set -- "$@" --force; fi
  log "cusp-node $*"
  cusp-node "$@"
  printf '%s' "$want" >"$MARK"
}

health() {
  # `cusp-node start` serves its live state on 127.0.0.1:7470 (node/src/status-server.ts); /health is 200 only
  # while the gateway link is connected.
  if curl -fsS --max-time 5 -o /dev/null http://127.0.0.1:7470/health; then
    echo "connected"
    exit 0
  fi
  echo "not connected"
  exit 1
}

cmd="${1:-start}"
case "$cmd" in
  start)
    shift || true
    wait_engine
    init_once
    exec cusp-node start --drain-timeout "${CUSP_DRAIN_SECONDS:-30}" "$@"
    ;;
  health) health ;;
  *) exec cusp-node "$@" ;;
esac
