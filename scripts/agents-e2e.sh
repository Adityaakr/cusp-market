#!/usr/bin/env bash
# CUSP's agent distribution, end to end on local validators:
#   1. starts the local CUSP stack (scripts/local-stack.sh) and waits for it to seed;
#   2. agents/test/localnet.test.ts: the Solana Agent Kit plugin, the CUSP MCP server over stdio and the pay.sh house
#      buyer, each buying claims, opening a channel, calling the gateway with verified receipts and closing;
#   3. the pay.sh demo (agents/src/demo/pay-sh.ts): a second local validator runs the mainnet payment-channels binary
#      with USDC at the mainnet address; `pay gate` answers 402 with x402 `upto`; `pay curl` and `pay mcp` pay for CUSP
#      calls. Skipped with a note when the pay CLI is not installed (npm i -g @solana/pay, or set CUSP_PAY_BIN).
#
#   scripts/agents-e2e.sh
#
# Nothing is sent to mainnet except one read-only `solana program dump` of the payment-channels binary when it is
# not cached (its sha256 must equal the SDK pin). pay runs with a throwaway HOME in the run directory, so the user's
# pay accounts and keychain are never read. Every key is a fresh local test key.
#
# Environment: CUSP_RUN_DIR (a temp dir), CUSP_PAY_BIN (pay on PATH), CUSP_SF_SO / CUSP_SF_CACHE /
# CUSP_MAINNET_RPC (as in scripts/sf-channels.sh), the local stack's port variables (see scripts/local-stack.sh), and
# for the payment-channels validator CUSP_PAY_RPC_PORT (18998), CUSP_PAY_FAUCET_PORT (20050),
# CUSP_PAY_GOSSIP_PORT (20500), CUSP_PAY_DYNAMIC_PORTS (20501-20800), CUSP_PAY_GATE_PORT (18402),
# CUSP_HOUSE_PORT (18300).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-agents.XXXXXX")}"
PAY_RPC_PORT="${CUSP_PAY_RPC_PORT:-18998}"
PAY_RPC="http://127.0.0.1:${PAY_RPC_PORT}"
PROGRAM_ID="CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
PIN="$(sed -n 's/^export const PAYMENT_CHANNELS_MAINNET_SO_SHA256 = "\([0-9a-f]*\)";/\1/p' "$ROOT/sdk/src/payment-channels.ts")"
CACHE="${CUSP_SF_CACHE:-$HOME/.cache/cusp}"
MAINNET_RPC="${CUSP_MAINNET_RPC:-https://api.mainnet-beta.solana.com}"
PAY_BIN="${CUSP_PAY_BIN:-$(command -v pay || true)}"

case "${1:-}" in -h|--help) sed -n '2,22p' "$0"; exit 0 ;; "") ;; *) echo "unknown argument: $1" >&2; exit 2 ;; esac
say() { printf '\n==> %s\n' "$*"; }
mkdir -p "$RUN_DIR/logs"
STACK_DIR="$RUN_DIR/stack"
STACK_PID=""
PAYVAL_PID=""

cleanup() {
  local code=$?
  trap - EXIT INT TERM
  [ -n "$PAYVAL_PID" ] && kill "$PAYVAL_PID" 2>/dev/null && wait "$PAYVAL_PID" 2>/dev/null || true
  [ -n "$STACK_PID" ] && kill "$STACK_PID" 2>/dev/null && wait "$STACK_PID" 2>/dev/null || true
  rm -rf "$RUN_DIR/pay-validator/ledger"
  echo "run directory: $RUN_DIR"
  exit "$code"
}
trap cleanup EXIT INT TERM

if [ ! -d "$ROOT/agents/node_modules" ]; then
  say "Installing agents dependencies"
  (cd "$ROOT/agents" && npm ci --no-audit --no-fund --loglevel=error)
fi

say "Starting the local CUSP stack (log: $RUN_DIR/logs/local-stack.log)"
CUSP_RUN_DIR="$STACK_DIR" "$ROOT/scripts/local-stack.sh" >"$RUN_DIR/logs/local-stack.log" 2>&1 &
STACK_PID=$!
for _ in $(seq 1 600); do
  [ -f "$STACK_DIR/stack.json" ] && break
  kill -0 "$STACK_PID" 2>/dev/null || { tail -40 "$RUN_DIR/logs/local-stack.log" >&2; echo "the local stack exited" >&2; exit 1; }
  sleep 1
done
[ -f "$STACK_DIR/stack.json" ] || { echo "the local stack did not come up in 10 minutes" >&2; exit 1; }
echo "stack: $STACK_DIR/stack.json"

say "Agent Kit plugin, CUSP MCP server and house buyer against the stack"
(cd "$ROOT/agents" && CUSP_STACK_JSON="$STACK_DIR/stack.json" CUSP_EVIDENCE_OUT="$RUN_DIR/agents-evidence.json" \
  node_modules/.bin/tsx --test test/localnet.test.ts) 2>&1 | tee "$RUN_DIR/logs/agents-localnet.log"

if [ -z "$PAY_BIN" ]; then
  say "Skipping the pay.sh demo: no pay CLI (npm i -g @solana/pay, or set CUSP_PAY_BIN)"
  exit 0
fi

say "Payment-channels validator: the mainnet binary and USDC at the mainnet address"
SO="${CUSP_SF_SO:-$CACHE/payment_channels-$PIN.so}"
if [ ! -f "$SO" ]; then
  echo "reading the payment-channels program from mainnet ($MAINNET_RPC, read only)"
  mkdir -p "$(dirname "$SO")"
  solana program dump --url "$MAINNET_RPC" "$PROGRAM_ID" "$SO.tmp" >/dev/null
  mv "$SO.tmp" "$SO"
fi
GOT="$(shasum -a 256 "$SO" | cut -d' ' -f1)"
[ "$GOT" = "$PIN" ] || { echo "payment-channels binary sha256 $GOT is not the pinned $PIN; review the upgrade first" >&2; exit 1; }
mkdir -p "$RUN_DIR/pay-validator"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/spot/harness.ts prepare --run-dir "$RUN_DIR/pay-validator")
solana-test-validator --ledger "$RUN_DIR/pay-validator/ledger" --reset --quiet --bind-address 127.0.0.1 \
  --rpc-port "$PAY_RPC_PORT" --faucet-port "${CUSP_PAY_FAUCET_PORT:-20050}" --gossip-port "${CUSP_PAY_GOSSIP_PORT:-20500}" \
  --dynamic-port-range "${CUSP_PAY_DYNAMIC_PORTS:-20501-20800}" \
  --bpf-program "$PROGRAM_ID" "$SO" --account "$USDC" "$RUN_DIR/pay-validator/usdc-mint.json" \
  >"$RUN_DIR/logs/pay-validator.log" 2>&1 &
PAYVAL_PID=$!
for _ in $(seq 1 60); do
  curl -s -X POST "$PAY_RPC" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' | grep -q '"ok"' && break
  sleep 1
done

say "pay.sh: pay gate, pay curl and pay mcp buying CUSP inference ($("$PAY_BIN" --version))"
(cd "$ROOT/agents" && node_modules/.bin/tsx src/demo/pay-sh.ts --stack "$STACK_DIR/stack.json" --pay-rpc "$PAY_RPC" \
  --mint-authority "$RUN_DIR/pay-validator/keys/usdc-mint-authority.json" --pay-bin "$PAY_BIN" --work "$RUN_DIR/pay-sh" \
  --gate-port "${CUSP_PAY_GATE_PORT:-18402}" --house-port "${CUSP_HOUSE_PORT:-18300}" --evidence "$RUN_DIR/pay-sh-evidence.json") \
  2>&1 | tee "$RUN_DIR/logs/pay-sh.log"
