#!/usr/bin/env bash
# The spot lane's 402 front door and the `standard` admission mode (K1) on a throwaway local validator running the
# exact mainnet binary of the Solana Foundation payment-channels program:
#   1. gateway/src/spot/standard-harness.ts: `standard` admits the x402 `upto` and MPP `session` channel shapes and
#      still refuses every loss case of docs/spot-payment-channels.md, with each loss shown on chain;
#   2. gateway/src/spot/front-door-e2e.ts: clients with no CUSP account pay through the 402 front door and get
#      inference: `pay curl` (x402 and MPP), the x402 TypeScript reference client, and CUSP's own builders; overpaying,
#      forged and replayed credentials are refused with no money moved.
#
#   scripts/sf-front-door.sh
#
# Environment: CUSP_PAY_BIN (the `pay` CLI, solana-foundation/pay release pay-v0.30.0; default `pay` on PATH),
# CUSP_X402_CLIENTS (a directory to install the pinned x402 TS clients into; default under the run directory;
# CUSP_SKIP_TS_CLIENT=1 skips them), CUSP_SF_SO, CUSP_SF_CACHE, CUSP_MAINNET_RPC (read only), CUSP_RUN_DIR, the
# validator ports as in scripts/sf-channels.sh, and CUSP_FRONT_DOOR_PORT (18480; uses it and the next port).
# Nothing is sent to mainnet. USDC is a local mint placed at the mainnet USDC address.
set -euo pipefail
export CUSP_RPC_PORT="${CUSP_RPC_PORT:-18999}" CUSP_FAUCET_PORT="${CUSP_FAUCET_PORT:-20000}"
export CUSP_GOSSIP_PORT="${CUSP_GOSSIP_PORT:-20100}" CUSP_DYNAMIC_PORTS="${CUSP_DYNAMIC_PORTS:-20101-20400}"
. "$(dirname "${BASH_SOURCE[0]}")/lib/local-validator.sh"

PROGRAM_ID="CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
PIN="$(sed -n 's/^export const PAYMENT_CHANNELS_MAINNET_SO_SHA256 = "\([0-9a-f]*\)";/\1/p' "$ROOT/sdk/src/payment-channels.ts")"
CACHE="${CUSP_SF_CACHE:-$HOME/.cache/cusp}"
MAINNET_RPC="${CUSP_MAINNET_RPC:-https://api.mainnet-beta.solana.com}"
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-front-door.XXXXXX")}"
FD_PORT="${CUSP_FRONT_DOOR_PORT:-18480}"
PAY_BIN="${CUSP_PAY_BIN:-$(command -v pay || true)}"
CLIENTS="${CUSP_X402_CLIENTS:-$RUN_DIR/x402-clients}"
# The x402 TS reference client versions this proof was run with.
X402_PKGS=("@x402/fetch@2.34.0" "@x402/svm@2.34.0" "@x402/core@2.34.0" "@solana/kit@8.6.0")

case "${1:-}" in -h|--help) sed -n '2,19p' "$0"; exit 0 ;; "") ;; *) echo "unknown argument: $1" >&2; exit 2 ;; esac
[ -n "$PIN" ] || { echo "could not read the pinned sha256 from sdk/src/payment-channels.ts" >&2; exit 1; }
[ -n "$PAY_BIN" ] && [ -x "$PAY_BIN" ] || { echo "the pay CLI was not found: set CUSP_PAY_BIN (solana-foundation/pay release pay-v0.30.0)" >&2; exit 1; }

cusp_check_tools
cusp_check_ports "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GOSSIP_PORT" "$FD_PORT" "$((FD_PORT + 1))"
mkdir -p "$RUN_DIR/keys" "$RUN_DIR/logs"

cleanup() {
  local code=$?
  trap - EXIT INT TERM
  cusp_stop_validator
  if [ "$code" -eq 0 ]; then rm -rf "$RUN_DIR/ledger"; fi
  echo "run directory: $RUN_DIR"
  exit "$code"
}
trap cleanup EXIT INT TERM

sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
SO="${CUSP_SF_SO:-$CACHE/payment_channels-$PIN.so}"
if [ ! -f "$SO" ]; then
  say "Reading the payment-channels program from mainnet ($MAINNET_RPC, read only)"
  mkdir -p "$(dirname "$SO")"
  solana program dump --url "$MAINNET_RPC" "$PROGRAM_ID" "$SO.tmp" >/dev/null
  mv "$SO.tmp" "$SO"
fi
GOT="$(sha "$SO")"
[ "$GOT" = "$PIN" ] || { echo "the payment-channels binary at $SO has sha256 $GOT, not the pinned $PIN" >&2; exit 1; }
echo "program binary: $SO (sha256 $GOT, matches the pin)"
echo "pay CLI: $PAY_BIN ($("$PAY_BIN" --version 2>/dev/null | head -1))"

TS_ARGS=()
if [ "${CUSP_SKIP_TS_CLIENT:-0}" != 1 ]; then
  if [ ! -d "$CLIENTS/node_modules/@x402/svm" ]; then
    say "Installing the x402 TS reference client (${X402_PKGS[*]})"
    mkdir -p "$CLIENTS"
    [ -f "$CLIENTS/package.json" ] || echo '{"name":"cusp-x402-clients","private":true,"type":"module"}' >"$CLIENTS/package.json"
    (cd "$CLIENTS" && npm install --no-audit --no-fund --loglevel=error --save-exact "${X402_PKGS[@]}")
  fi
  TS_ARGS=(--x402-clients "$CLIENTS")
fi

cusp_install_node_deps
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/spot/harness.ts prepare --run-dir "$RUN_DIR")
cusp_start_validator "$RUN_DIR" --bpf-program "$PROGRAM_ID" "$SO" --account "$USDC" "$RUN_DIR/usdc-mint.json"

say "Standard admission mode against the mainnet binary"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/spot/standard-harness.ts --rpc "$RPC" --run-dir "$RUN_DIR" --so "$SO") 2>&1 | tee "$RUN_DIR/standard-mode.log"

say "The 402 front door with reference clients"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/spot/front-door-e2e.ts --rpc "$RPC" --run-dir "$RUN_DIR" --pay "$PAY_BIN" --port "$FD_PORT" "${TS_ARGS[@]}") 2>&1 | tee "$RUN_DIR/front-door.log"
