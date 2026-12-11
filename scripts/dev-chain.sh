#!/usr/bin/env bash
# One command for the CUSP app on chain: a fresh local validator with the CUSP program deployed, a seeded demo
# market, the gateway, provider nodes (labeled stub models), a local test faucet, and the app in chain mode.
#
#   npm run dev:chain              # app on http://localhost:3020/app
#   PORT=3030 npm run dev:chain    # another app port
#   npm run dev:chain -- --build   # rebuild the program first
#
# The stack is scripts/local-stack.sh (RPC 18899, gateway 18080, faucet 18090); it resets its ledger on every start.
# Ctrl-C stops the app and the whole stack.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-3020}"
RUN_DIR="${CUSP_RUN_DIR:-$ROOT/gateway/.local/stack}"
# local-stack.sh clears $RUN_DIR/logs on start, so this script's own log sits beside it.
STACK_LOG="$RUN_DIR/dev-chain-stack.log"
mkdir -p "$RUN_DIR"

STACK_PID=""
APP_PID=""
cleanup() {
  trap - EXIT INT TERM
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
  if [ -n "$STACK_PID" ] && kill -0 "$STACK_PID" 2>/dev/null; then
    kill -TERM "$STACK_PID" 2>/dev/null || true
    wait "$STACK_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "port $PORT is in use; set PORT to a free port" >&2
  exit 1
fi

rm -f "$RUN_DIR/stack.json"
echo "==> Starting the local CUSP stack (validator, program, seeded market, gateway); log: $STACK_LOG"
"$ROOT/scripts/local-stack.sh" "$@" >"$STACK_LOG" 2>&1 &
STACK_PID=$!

# The stack writes stack.json once the market is seeded and every service is up.
for _ in $(seq 1 600); do
  [ -f "$RUN_DIR/stack.json" ] && break
  if ! kill -0 "$STACK_PID" 2>/dev/null; then
    echo "the local stack exited; last lines of its log:" >&2
    tail -30 "$STACK_LOG" >&2
    exit 1
  fi
  sleep 1
done
[ -f "$RUN_DIR/stack.json" ] || { echo "the local stack did not come up in 10 minutes" >&2; exit 1; }
echo "==> Stack is up: RPC http://127.0.0.1:18899, gateway http://127.0.0.1:18080, faucet http://127.0.0.1:18090"

echo "==> Starting the app in chain mode on http://localhost:$PORT/app"
cd "$ROOT"
NEXT_PUBLIC_CUSP_MODE=chain \
NEXT_PUBLIC_SOLANA_RPC_URL="${NEXT_PUBLIC_SOLANA_RPC_URL:-http://127.0.0.1:18899}" \
NEXT_PUBLIC_CUSP_GATEWAY_URL="${NEXT_PUBLIC_CUSP_GATEWAY_URL:-http://127.0.0.1:18080}" \
NEXT_PUBLIC_CUSP_FAUCET_URL="${NEXT_PUBLIC_CUSP_FAUCET_URL:-http://127.0.0.1:18090/faucet}" \
  node_modules/.bin/next dev -p "$PORT" &
APP_PID=$!
wait "$APP_PID"
