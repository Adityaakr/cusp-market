#!/usr/bin/env bash
# A long-running local CUSP market to build apps against. Starts a fresh local validator, deploys the program,
# seeds a market at product-doc scale (live blocks, an open auction, resale listings, a demo buyer with receipts)
# and keeps the gateway, provider nodes, labeled stub models and a local test faucet running until Ctrl-C.
#
#   scripts/local-stack.sh            # writes gateway/.local/stack/stack.json describing everything
#   scripts/local-stack.sh --build    # rebuild the program first
#
# Ports: RPC 18899 (ws 18900), gateway 18080, faucet 18090, stub models 18101+, provider nodes 18201+.
# Environment: CUSP_RUN_DIR (gateway/.local/stack), CUSP_RPC_PORT, CUSP_GATEWAY_PORT, CUSP_FAUCET_PORT,
# CUSP_GOSSIP_PORT, CUSP_DYNAMIC_PORTS, CUSP_DEV_FAUCET_PORT, CUSP_STUB_PORT, CUSP_NODE_PORT.
# Local only: test USDC, test keys, a throwaway ledger reset on every start.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/local-validator.sh"

RUN_DIR="${CUSP_RUN_DIR:-$ROOT/gateway/.local/stack}"
DEV_FAUCET_PORT="${CUSP_DEV_FAUCET_PORT:-18090}"
BUILD=0
for a in "$@"; do
  case "$a" in
    --build) BUILD=1 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

cusp_check_tools
# shellcheck disable=SC2086
cusp_check_ports "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GATEWAY_PORT" "$GOSSIP_PORT" "$DEV_FAUCET_PORT" $SERVICE_PORTS
# Only what a previous run wrote: the ledger is reset anyway, keys are reused.
rm -rf "$RUN_DIR/ledger" "$RUN_DIR/gateway" "$RUN_DIR/logs" "$RUN_DIR/stack.json" "$RUN_DIR/buyer-c-sealed-bid.json"
mkdir -p "$RUN_DIR/keys" "$RUN_DIR/logs"

STACK_PID=""
cleanup() {
  local code=$?
  trap - EXIT INT TERM
  if [ -n "$STACK_PID" ] && kill -0 "$STACK_PID" 2>/dev/null; then
    kill "$STACK_PID" 2>/dev/null || true
    wait "$STACK_PID" 2>/dev/null || true
  fi
  cusp_stop_validator
  echo "stopped; run directory: $RUN_DIR"
  exit "$code"
}
trap cleanup EXIT INT TERM

cusp_build_if_needed "$BUILD"
cusp_install_node_deps
cusp_prepare_program "$RUN_DIR"
cusp_start_validator "$RUN_DIR"
cusp_deploy "$RUN_DIR"

say "Seeding the market and starting services"
(cd "$ROOT/gateway" && exec node_modules/.bin/tsx src/e2e/stack.ts \
  --rpc "$RPC" --run-dir "$RUN_DIR" --admin "$ADMIN" \
  --gateway-port "$GATEWAY_PORT" --faucet-port "$DEV_FAUCET_PORT" --stub-port "$STUB_PORT" --node-port "$NODE_PORT") &
STACK_PID=$!
wait "$STACK_PID"
