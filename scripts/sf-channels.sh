#!/usr/bin/env bash
# The Solana Foundation payment-channels program on a throwaway local validator, running the exact binary that is live
# on mainnet, with CUSP's spot admission check and settler against it (gateway/src/spot/harness.ts):
#   an admitted channel whose requestClose is answered by settleAndSeal and distribute, and the refusals
#   (self-splits, 1 s grace, wrong payee, look-alike mint, unregistered signer), with the loss each refusal prevents.
#
#   scripts/sf-channels.sh
#
# The binary is read from mainnet once with `solana program dump` (a read-only RPC call to the public endpoint) and
# cached; its sha256 must equal PAYMENT_CHANNELS_MAINNET_SO_SHA256 in sdk/src/payment-channels.ts. If the Foundation
# upgrades the program, the pin fails loudly: re-run the dump, review the upgrade, then update the pin.
# Nothing is sent to mainnet. USDC is a local mint placed at the mainnet USDC address with a local mint authority.
#
# Environment: CUSP_SF_SO (a binary to use instead of the cache), CUSP_SF_CACHE (~/.cache/cusp),
# CUSP_MAINNET_RPC (https://api.mainnet-beta.solana.com, read only), CUSP_RUN_DIR, and the validator ports
# CUSP_RPC_PORT (18999), CUSP_FAUCET_PORT (20000), CUSP_GOSSIP_PORT (20100), CUSP_DYNAMIC_PORTS (20101-20400).
set -euo pipefail
export CUSP_RPC_PORT="${CUSP_RPC_PORT:-18999}" CUSP_FAUCET_PORT="${CUSP_FAUCET_PORT:-20000}"
export CUSP_GOSSIP_PORT="${CUSP_GOSSIP_PORT:-20100}" CUSP_DYNAMIC_PORTS="${CUSP_DYNAMIC_PORTS:-20101-20400}"
. "$(dirname "${BASH_SOURCE[0]}")/lib/local-validator.sh"

PROGRAM_ID="CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
PIN="$(sed -n 's/^export const PAYMENT_CHANNELS_MAINNET_SO_SHA256 = "\([0-9a-f]*\)";/\1/p' "$ROOT/sdk/src/payment-channels.ts")"
CACHE="${CUSP_SF_CACHE:-$HOME/.cache/cusp}"
MAINNET_RPC="${CUSP_MAINNET_RPC:-https://api.mainnet-beta.solana.com}"
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-sf.XXXXXX")}"

case "${1:-}" in -h|--help) sed -n '2,17p' "$0"; exit 0 ;; "") ;; *) echo "unknown argument: $1" >&2; exit 2 ;; esac
[ -n "$PIN" ] || { echo "could not read the pinned sha256 from sdk/src/payment-channels.ts" >&2; exit 1; }

cusp_check_tools
cusp_check_ports "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GOSSIP_PORT"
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
if [ "$GOT" != "$PIN" ]; then
  echo "the payment-channels binary at $SO has sha256 $GOT, not the pinned $PIN." >&2
  echo "If mainnet was upgraded, review the upgrade before moving the pin." >&2
  exit 1
fi
echo "program binary: $SO (sha256 $GOT, matches the pin)"

cusp_install_node_deps
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/spot/harness.ts prepare --run-dir "$RUN_DIR")
cusp_start_validator "$RUN_DIR" --bpf-program "$PROGRAM_ID" "$SO" --account "$USDC" "$RUN_DIR/usdc-mint.json"

say "Running the payment-channels scenarios"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/spot/harness.ts run --rpc "$RPC" --run-dir "$RUN_DIR" --so "$SO") 2>&1 | tee "$RUN_DIR/sf-channels.log"
