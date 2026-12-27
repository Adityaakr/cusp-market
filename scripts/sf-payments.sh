#!/usr/bin/env bash
# CUSP's payments engine (api/src/payments: ChannelSession holds, admission, settler) against the Solana Foundation
# payment-channels program on a throwaway local validator, running the exact binary that is live on mainnet:
# leg 1: open, admission, 50 holds and captures, settle 4 per transaction (threshold and 15-minute ceiling), a replayed
# capture, cooperative close with the final voucher, a buyer's request_close answered within the grace, and the books;
# leg 2: CUSP-funded provider channels (open, top up, close-watch), router-key vouchers per checked response, a
# withheld voucher, the router-key exposure cap, and the provider settling and distributing its own vouchers.
#
# front door (--steps front-door, needs the pay CLI): the Worker front door in `wrangler dev` (real Durable
# Objects), paid by `pay curl` over MPP session and x402 exact, then the settlement loop and the provider's claim.
#
#   scripts/sf-payments.sh [--out DIR] [--steps "leg1 leg2 hub front-door"]
#
# The binary is read from mainnet once with `solana program dump` (a read-only RPC call) and cached; its sha256 must
# equal PAYMENT_CHANNELS_MAINNET_SO_SHA256 in sdk/src/payment-channels.ts. Nothing is sent to mainnet. Money is a
# CUSP test mint (6 decimals, no freeze authority) created per run; every key is generated per run.
#
# Environment: CUSP_SF_SO (a binary to use instead of the cache), CUSP_SF_CACHE (~/.cache/cusp),
# CUSP_MAINNET_RPC (https://api.mainnet-beta.solana.com, read only), CUSP_RUN_DIR, and the validator ports
# CUSP_RPC_PORT (19999), CUSP_FAUCET_PORT (21000), CUSP_GOSSIP_PORT (21100), CUSP_DYNAMIC_PORTS (21101-21400),
# CUSP_PAY_BIN (the pay CLI for the front-door step), CUSP_WORKER_PORT (18797), CUSP_X402_CLIENTS (a folder with the
# pinned x402 TypeScript reference client, @x402/fetch, @x402/svm and @x402/core 2.35.0 with @solana/kit 8.6.0: the
# front-door step then pays with it too), and CUSP_RECLAIM=1 (the front-door step also waits 1500 slots to see closed
# channels' rent come back; the validator then makes faster slots, and the wait takes about seven minutes).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RPC_PORT="${CUSP_RPC_PORT:-19999}"
FAUCET_PORT="${CUSP_FAUCET_PORT:-21000}"
GOSSIP_PORT="${CUSP_GOSSIP_PORT:-21100}"
DYN_PORTS="${CUSP_DYNAMIC_PORTS:-21101-21400}"
RPC="http://127.0.0.1:${RPC_PORT}"
PROGRAM_ID="CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX"
PIN="$(sed -n 's/^export const PAYMENT_CHANNELS_MAINNET_SO_SHA256 = "\([0-9a-f]*\)";/\1/p' "$ROOT/sdk/src/payment-channels.ts")"
CACHE="${CUSP_SF_CACHE:-$HOME/.cache/cusp}"
MAINNET_RPC="${CUSP_MAINNET_RPC:-https://api.mainnet-beta.solana.com}"
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-sfp.XXXXXX")}"
OUT=""
STEPS="leg1 leg2 hub"
VALIDATOR_PID=""

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    --out) OUT="$2"; shift 2 ;;
    --steps) STEPS="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
OUT="${OUT:-$RUN_DIR/results}"
[ -n "$PIN" ] || { echo "could not read the pinned sha256 from sdk/src/payment-channels.ts" >&2; exit 1; }
for t in solana-test-validator solana node curl; do command -v "$t" >/dev/null 2>&1 || { echo "missing $t" >&2; exit 1; }; done
for p in "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GOSSIP_PORT"; do
  if lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $p is in use; set CUSP_RPC_PORT and friends" >&2; exit 1; fi
done
mkdir -p "$RUN_DIR/logs" "$OUT"

say() { printf '\n==> %s\n' "$*"; }
cleanup() {
  local code=$?
  trap - EXIT INT TERM
  if [ -n "$VALIDATOR_PID" ] && kill -0 "$VALIDATOR_PID" 2>/dev/null; then kill "$VALIDATOR_PID" 2>/dev/null || true; wait "$VALIDATOR_PID" 2>/dev/null || true; fi
  if [ "$code" -eq 0 ]; then rm -rf "$RUN_DIR/ledger"; fi
  echo "run directory: $RUN_DIR"
  exit "$code"
}
trap cleanup EXIT INT TERM

SO="${CUSP_SF_SO:-$CACHE/payment_channels-$PIN.so}"
if [ ! -f "$SO" ]; then
  say "Reading the payment-channels program from mainnet ($MAINNET_RPC, read only)"
  mkdir -p "$(dirname "$SO")"
  solana program dump --url "$MAINNET_RPC" "$PROGRAM_ID" "$SO.tmp" >/dev/null
  mv "$SO.tmp" "$SO"
fi
GOT="$(shasum -a 256 "$SO" | cut -d' ' -f1)"
[ "$GOT" = "$PIN" ] || { echo "binary $SO has sha256 $GOT, not the pinned $PIN; review any upgrade before moving the pin" >&2; exit 1; }
echo "program binary: $SO (sha256 $GOT, matches the pin)"

for pkg in sdk api; do
  [ -d "$ROOT/$pkg/node_modules" ] || (cd "$ROOT/$pkg" && npm ci --no-audit --no-fund --loglevel=error)
done

say "Starting solana-test-validator on $RPC"
# A local mint at the mainnet USDC address (per-run authority), for clients that only auto-pay known stablecoins.
(cd "$ROOT/api" && node_modules/.bin/tsx test/payments/local-usdc.ts --dir "$RUN_DIR/usdc") >/dev/null
FAST_SLOTS=()
[ "${CUSP_RECLAIM:-0}" != 1 ] || FAST_SLOTS=(--ticks-per-slot 32)
solana-test-validator ${FAST_SLOTS[@]+"${FAST_SLOTS[@]}"} --reset --quiet --ledger "$RUN_DIR/ledger" --bind-address 127.0.0.1 \
  --rpc-port "$RPC_PORT" --faucet-port "$FAUCET_PORT" --gossip-port "$GOSSIP_PORT" --dynamic-port-range "$DYN_PORTS" \
  --bpf-program "$PROGRAM_ID" "$SO" --account EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v "$RUN_DIR/usdc/usdc-mint.json" >"$RUN_DIR/logs/validator.log" 2>&1 &
VALIDATOR_PID=$!
for i in $(seq 1 120); do
  curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$RPC" 2>/dev/null | grep -q '"ok"' && break
  kill -0 "$VALIDATOR_PID" 2>/dev/null || { tail -20 "$RUN_DIR/logs/validator.log" >&2; exit 1; }
  [ "$i" = 120 ] && { echo "validator did not become healthy in 60s" >&2; exit 1; }
  sleep 0.5
done
echo "validator is up ($(solana --url "$RPC" cluster-version 2>/dev/null || echo unknown version))"
printf '{"programSha256":"%s","validator":"%s"}\n' "$GOT" "$(solana-test-validator --version | head -n1)" >"$OUT/binary.json"

has() { case " $STEPS " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }

if has leg1; then
  say "Leg 1: operator-mode channels through the payments engine"
  (cd "$ROOT/api" && node_modules/.bin/tsx test/payments/localnet.ts --rpc "$RPC" --out "$OUT") 2>&1 | tee "$RUN_DIR/logs/leg1.log"
fi
if has leg2; then
  say "Leg 2: CUSP-funded provider channels, router-key vouchers, the provider's own claims"
  (cd "$ROOT/api" && node_modules/.bin/tsx test/payments/localnet-leg2.ts --rpc "$RPC" --out "$OUT") 2>&1 | tee "$RUN_DIR/logs/leg2.log"
fi
if has hub; then
  say "Hub: both legs through the settlement loop, from serve to the provider's withdraw"
  (cd "$ROOT/api" && node_modules/.bin/tsx test/payments/hub-run.ts --rpc "$RPC" --out "$OUT") 2>&1 | tee "$RUN_DIR/logs/hub.log"
fi
if has front-door; then
  PAY_BIN="${CUSP_PAY_BIN:-$(command -v pay || true)}"
  [ -n "$PAY_BIN" ] && [ -x "$PAY_BIN" ] || { echo "the front-door step needs the pay CLI: set CUSP_PAY_BIN" >&2; exit 1; }
  WORKER_PORT="${CUSP_WORKER_PORT:-18797}"
  if lsof -nP -iTCP:"$WORKER_PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $WORKER_PORT is in use; set CUSP_WORKER_PORT" >&2; exit 1; fi
  MORE=()
  [ -z "${CUSP_X402_CLIENTS:-}" ] || MORE+=(--x402-clients "$CUSP_X402_CLIENTS")
  [ "${CUSP_RECLAIM:-0}" != 1 ] || MORE+=(--reclaim)
  say "Front door: the Worker in wrangler dev, paid by pay curl, the SDK and the x402 reference client"
  (cd "$ROOT/api" && node_modules/.bin/tsx test/payments/front-door-worker.ts --rpc "$RPC" --out "$OUT/front-door" --pay "$PAY_BIN" --usdc-authority "$RUN_DIR/usdc/usdc-authority.hex" --port "$WORKER_PORT" ${MORE[@]+"${MORE[@]}"}) 2>&1 | tee "$RUN_DIR/logs/front-door.log"
fi
