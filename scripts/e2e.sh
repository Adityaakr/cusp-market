#!/usr/bin/env bash
# CUSP end to end, in one command, on a throwaway local validator:
#   build the program (if needed) -> start solana-test-validator -> deploy -> run the full market cycle
#   (register providers, sealed auction, clear, redeem through the gateway, resell, miss, slash) -> print the result.
#
#   scripts/e2e.sh            # uses the existing build if there is one
#   scripts/e2e.sh --build    # rebuild the program first
#
# Environment: CUSP_RPC_PORT (18899), CUSP_FAUCET_PORT (19900), CUSP_GATEWAY_PORT (18080),
# CUSP_RUN_DIR (a fresh temporary directory; keys, logs, ledger and e2e-summary.json go here),
# CUSP_KEEP_LEDGER=1 to keep the run directory afterwards (it is kept anyway when the run fails).
# Nothing here touches devnet, mainnet or your Solana CLI config: every command passes its URL and keypair.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RPC_PORT="${CUSP_RPC_PORT:-18899}"
FAUCET_PORT="${CUSP_FAUCET_PORT:-19900}"
GATEWAY_PORT="${CUSP_GATEWAY_PORT:-18080}"
GOSSIP_PORT="${CUSP_GOSSIP_PORT:-19100}"
DYN_PORTS="${CUSP_DYNAMIC_PORTS:-19101-19400}"
RPC="http://127.0.0.1:${RPC_PORT}"
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-e2e.XXXXXX")}"
SO="$ROOT/protocol/target/deploy/cusp.so"
PROGRAM_KEY="$ROOT/protocol/keys/cusp-program-keypair.json"
BUILD=0
for a in "$@"; do
  case "$a" in
    --build) BUILD=1 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

say() { printf '\n==> %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "missing $1: $2" >&2; exit 1; }; }

need solana-test-validator "install the Solana (Agave) CLI: https://solana.com/docs/intro/installation"
need solana "install the Solana (Agave) CLI"
need solana-keygen "install the Solana (Agave) CLI"
need node "install Node.js 22+"
need npm "install Node.js 22+"
need curl "install curl"

for p in "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GATEWAY_PORT" "$GOSSIP_PORT"; do
  if lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port $p is in use; set CUSP_RPC_PORT / CUSP_FAUCET_PORT / CUSP_GATEWAY_PORT / CUSP_GOSSIP_PORT to free ports" >&2
    exit 1
  fi
done

mkdir -p "$RUN_DIR/keys" "$RUN_DIR/logs"
VALIDATOR_PID=""
cleanup() {
  local code=$?
  if [ -n "$VALIDATOR_PID" ] && kill -0 "$VALIDATOR_PID" 2>/dev/null; then
    kill "$VALIDATOR_PID" 2>/dev/null || true
    wait "$VALIDATOR_PID" 2>/dev/null || true
  fi
  if [ "$code" -eq 0 ] && [ "${CUSP_KEEP_LEDGER:-0}" != "1" ]; then
    rm -rf "$RUN_DIR/ledger"
  fi
  echo "run directory: $RUN_DIR (keys, logs$([ "$code" -eq 0 ] || echo ', ledger'), e2e-summary.json)"
  exit "$code"
}
trap cleanup EXIT INT TERM

if [ "$BUILD" = 1 ] || [ ! -f "$SO" ]; then
  say "Building the CUSP program"
  "$ROOT/protocol/scripts/build.sh"
fi

for pkg in sdk gateway; do
  if [ ! -d "$ROOT/$pkg/node_modules" ]; then
    say "Installing $pkg dependencies"
    (cd "$ROOT/$pkg" && npm ci --no-audit --no-fund --loglevel=error)
  fi
done

say "Starting solana-test-validator on $RPC (ledger in $RUN_DIR/ledger)"
solana-test-validator --reset --quiet \
  --ledger "$RUN_DIR/ledger" \
  --bind-address 127.0.0.1 \
  --rpc-port "$RPC_PORT" \
  --faucet-port "$FAUCET_PORT" \
  --gossip-port "$GOSSIP_PORT" \
  --dynamic-port-range "$DYN_PORTS" \
  >"$RUN_DIR/logs/validator.log" 2>&1 &
VALIDATOR_PID=$!
for i in $(seq 1 120); do
  if curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$RPC" 2>/dev/null | grep -q '"ok"'; then
    break
  fi
  if ! kill -0 "$VALIDATOR_PID" 2>/dev/null; then
    echo "validator exited; last lines of its log:" >&2
    tail -20 "$RUN_DIR/logs/validator.log" >&2
    exit 1
  fi
  [ "$i" = 120 ] && { echo "validator did not become healthy in 60s" >&2; exit 1; }
  sleep 0.5
done
echo "validator is up ($(solana --url "$RPC" cluster-version 2>/dev/null || echo unknown version))"

say "Deploying the program"
ADMIN="$RUN_DIR/keys/admin.json"
solana-keygen new --no-bip39-passphrase --silent --force --outfile "$ADMIN" >/dev/null
solana airdrop 100 "$(solana-keygen pubkey "$ADMIN")" --url "$RPC" --commitment confirmed >/dev/null
solana program deploy "$SO" \
  --program-id "$PROGRAM_KEY" \
  --url "$RPC" --keypair "$ADMIN" --commitment confirmed \
  2>&1 | tee "$RUN_DIR/logs/deploy.log"

say "Running the market cycle"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/e2e/cycle.ts \
  --rpc "$RPC" --run-dir "$RUN_DIR" --admin "$ADMIN" --gateway-port "$GATEWAY_PORT") 2>&1 | tee "$RUN_DIR/e2e.log"
exit "${PIPESTATUS[0]}"
