#!/usr/bin/env bash
# CUSP end to end, in one command, on a throwaway local validator:
#   build the program (if needed) -> start solana-test-validator -> deploy -> run the full market cycle
#   (register providers, sealed auction, clear, redeem through the gateway, resell, miss, slash) -> print the result.
#
#   scripts/e2e.sh            # uses the existing build if there is one
#   scripts/e2e.sh --build    # rebuild the program first
#
# Environment: CUSP_RPC_PORT (18899), CUSP_FAUCET_PORT (19900), CUSP_GATEWAY_PORT (18080), CUSP_GOSSIP_PORT (19100),
# CUSP_DYNAMIC_PORTS (19101-19400), CUSP_STUB_PORT (18101-18103), CUSP_NODE_PORT (18201-18203),
# CUSP_RUN_DIR (a fresh temporary directory; keys, logs and e2e-summary.json go here),
# CUSP_KEEP_LEDGER=1 to keep the ledger afterwards (it is kept anyway when the run fails).
# Localnet only, and it never touches your Solana CLI config: every command passes its URL and keypair. The deploy
# goes through scripts/deploy.sh, and the cycle replays the launch ceremony (upgrade-authority init, handover to a
# multisig stand-in) and an emergency pause drill.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/local-validator.sh"

RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-e2e.XXXXXX")}"
BUILD=0
for a in "$@"; do
  case "$a" in
    --build) BUILD=1 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

cusp_check_tools
# shellcheck disable=SC2086
cusp_check_ports "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GATEWAY_PORT" "$GOSSIP_PORT" $SERVICE_PORTS
mkdir -p "$RUN_DIR/keys" "$RUN_DIR/logs"

cleanup() {
  local code=$?
  trap - EXIT INT TERM
  cusp_stop_validator
  if [ "$code" -eq 0 ] && [ "${CUSP_KEEP_LEDGER:-0}" != "1" ]; then rm -rf "$RUN_DIR/ledger"; fi
  echo "run directory: $RUN_DIR"
  exit "$code"
}
trap cleanup EXIT INT TERM

cusp_build_if_needed "$BUILD"
cusp_install_node_deps
cusp_prepare_program "$RUN_DIR"
cusp_start_validator "$RUN_DIR"
cusp_deploy "$RUN_DIR"

say "Running the market cycle"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/e2e/cycle.ts \
  --rpc "$RPC" --run-dir "$RUN_DIR" --admin "$ADMIN" --gateway-port "$GATEWAY_PORT" \
  --stub-port "$STUB_PORT" --node-port "$NODE_PORT") 2>&1 | tee "$RUN_DIR/e2e.log"
