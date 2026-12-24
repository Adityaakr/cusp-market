#!/usr/bin/env bash
# CUSP providers on the Solana Agent Registry (8004 on Solana), with the exact programs and configuration that are
# live on devnet (gateway/src/agent-registry/cli.ts scenario): register a provider as an agent, write CUSP outcomes as
# attestor feedback, an open review, a revocation and a refused self-review, then read identity and reputation back.
#
#   scripts/agent-registry.sh                 a throwaway local validator loaded with the devnet programs and accounts
#   scripts/agent-registry.sh --devnet DIR    devnet itself, with funded throwaway keys in DIR (owner.json,
#                                             attestor.json, reviewer.json); nothing is airdropped
#
# The three program binaries (agent-registry-8004, ATOM engine, Metaplex Core) and the registry's four configuration
# accounts are read from devnet once with read-only RPC calls and cached; each binary's sha256 must equal the pin
# below. If QuantuLabs upgrades a devnet program the pin fails loudly: re-run with a fresh cache, review the upgrade,
# then move the pin. Mainnet is never contacted, and the client refuses a mainnet genesis hash.
#
# Environment: CUSP_8004_CACHE (~/.cache/cusp/8004), CUSP_DEVNET_RPC (https://api.devnet.solana.com, read only on
# localnet runs), CUSP_RUN_DIR, CUSP_8004_OUT (evidence JSON; default in the run directory), and the validator ports
# CUSP_RPC_PORT (17899), CUSP_FAUCET_PORT (17950), CUSP_GOSSIP_PORT (17100), CUSP_DYNAMIC_PORTS (17101-17400).
set -euo pipefail
export CUSP_RPC_PORT="${CUSP_RPC_PORT:-17899}" CUSP_FAUCET_PORT="${CUSP_FAUCET_PORT:-17950}"
export CUSP_GOSSIP_PORT="${CUSP_GOSSIP_PORT:-17100}" CUSP_DYNAMIC_PORTS="${CUSP_DYNAMIC_PORTS:-17101-17400}"
. "$(dirname "${BASH_SOURCE[0]}")/lib/local-validator.sh"

REGISTRY="8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C"
ATOM="AToMufS4QD6hEXvcvBDg9m1AHeCLpmZQsyfYa5h9MwAF"
CORE="CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
# Devnet binaries as read on 2026-12-24, after QuantuLabs' 2026-12-21 redeploy (registry at slot 535457049, ATOM at
# 535456800; Core unchanged since slot 509311714). Earlier pins (2026-12-12): registry d1f95a54..., ATOM aad68092....
PIN_REGISTRY="47b8545ba7dbe3febd21595a2b46e12d4cf8e03cb12d931087c0aed60949a8a6"
PIN_ATOM="47b2bad801793c916a9c46a4a348a622e32f354f62849fc35548d3f74f5209a3"
PIN_CORE="7e033fd24ce189d9e7dc2600152c6c88ce80d662deeeb7ecc64f0c8437867cf7"
# root_config, registry_config of the base collection, the base collection (a Core collection), ATOM's atom_config.
ACCOUNTS=(GGQfKNpXq8HchNxecLfXi8D7xz9PDppdPAPgr5Fx4Nvd Djy4TKPvFyEumcVTDCqJUHWErKqcaeRj4ULWwaPkedor
  6CTyGPcn8dMwKEqgtvx2XCpkGUd7uqCVK6937RSM5bhA 4XeDhpmZ5GbfSbqgTcD3t6FKRXpMg8jixbqWDbthDSrk)
CACHE="${CUSP_8004_CACHE:-$HOME/.cache/cusp/8004}"
DEVNET_RPC="${CUSP_DEVNET_RPC:-https://api.devnet.solana.com}"

DEVNET_KEYS=""
case "${1:-}" in
  -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
  --devnet) DEVNET_KEYS="${2:?--devnet needs a directory of funded throwaway keys}" ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac
case "$DEVNET_RPC" in *mainnet*) echo "CUSP_DEVNET_RPC points at mainnet; refusing" >&2; exit 1 ;; esac

cusp_install_node_deps
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-8004.XXXXXX")}"
OUT="${CUSP_8004_OUT:-$RUN_DIR/agent-registry-evidence.json}"
mkdir -p "$RUN_DIR/logs"

if [ -n "$DEVNET_KEYS" ]; then
  say "Running the scenario on devnet ($DEVNET_RPC) with the keys in $DEVNET_KEYS"
  (cd "$ROOT/gateway" && node_modules/.bin/tsx src/agent-registry/cli.ts scenario --cluster devnet --rpc "$DEVNET_RPC" \
    --keys "$DEVNET_KEYS" --out "$OUT" --logs "$RUN_DIR/logs/feedback-logs.json") 2>&1 | tee "$RUN_DIR/logs/scenario.log"
  echo "evidence: $OUT"
  exit 0
fi

cusp_check_tools
cusp_check_ports "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GOSSIP_PORT"
mkdir -p "$RUN_DIR/keys" "$CACHE"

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
# Any key will do for the read-only devnet calls; the CLI wants one and never signs with it.
READER="$RUN_DIR/keys/reader.json"
solana-keygen new --no-bip39-passphrase --silent --force --outfile "$READER" >/dev/null

program() { # ID PIN -> path of the pinned binary
  local id="$1" pin="$2" so="$CACHE/$1-$2.so"
  if [ ! -f "$so" ]; then
    echo "reading $id from devnet ($DEVNET_RPC, read only)" >&2
    solana program dump --url "$DEVNET_RPC" --keypair "$READER" "$id" "$so.tmp" >/dev/null
    mv "$so.tmp" "$so"
  fi
  local got
  got="$(sha "$so")"
  if [ "$got" != "$pin" ]; then
    echo "the devnet binary of $id has sha256 $got, not the pinned $pin; review the upgrade before moving the pin" >&2
    rm -f "$so"
    exit 1
  fi
  echo "$so"
}

say "Loading the devnet 8004 programs (pinned) and configuration"
VALIDATOR_ARGS=()
for spec in "$REGISTRY:$PIN_REGISTRY" "$ATOM:$PIN_ATOM" "$CORE:$PIN_CORE"; do
  so="$(program "${spec%%:*}" "${spec##*:}")"
  echo "program ${spec%%:*}: sha256 ${spec##*:} (matches the pin)"
  VALIDATOR_ARGS+=(--upgradeable-program "${spec%%:*}" "$so" none)
done
for a in "${ACCOUNTS[@]}"; do
  f="$CACHE/$a.json"
  [ -f "$f" ] || solana account --url "$DEVNET_RPC" --keypair "$READER" "$a" --output json-compact --output-file "$f" >/dev/null
  VALIDATOR_ARGS+=(--account "$a" "$f")
done

cusp_start_validator "$RUN_DIR" "${VALIDATOR_ARGS[@]}"
for k in owner attestor reviewer; do
  solana-keygen new --no-bip39-passphrase --silent --force --outfile "$RUN_DIR/keys/$k.json" >/dev/null
done

say "Running the scenario"
(cd "$ROOT/gateway" && node_modules/.bin/tsx src/agent-registry/cli.ts scenario --cluster localnet --rpc "$RPC" \
  --keys "$RUN_DIR/keys" --airdrop --out "$OUT" --logs "$RUN_DIR/logs/feedback-logs.json") 2>&1 | tee "$RUN_DIR/logs/scenario.log"
echo "evidence: $OUT"
