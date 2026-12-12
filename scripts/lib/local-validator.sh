# Shared by scripts/e2e.sh and scripts/local-stack.sh: tool checks, build, a throwaway local validator, deploy.
# Localnet only: the validator binds 127.0.0.1 and every key is generated per run.
# Every Solana command passes --url and --keypair explicitly; the Solana CLI config is never read or changed.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RPC_PORT="${CUSP_RPC_PORT:-18899}"
FAUCET_PORT="${CUSP_FAUCET_PORT:-19900}"
GATEWAY_PORT="${CUSP_GATEWAY_PORT:-18080}"
GOSSIP_PORT="${CUSP_GOSSIP_PORT:-19100}"
DYN_PORTS="${CUSP_DYNAMIC_PORTS:-19101-19400}"
# Stub model servers and provider nodes take three consecutive ports each from these bases.
STUB_PORT="${CUSP_STUB_PORT:-18101}"
NODE_PORT="${CUSP_NODE_PORT:-18201}"
SERVICE_PORTS="$STUB_PORT $((STUB_PORT + 1)) $((STUB_PORT + 2)) $NODE_PORT $((NODE_PORT + 1)) $((NODE_PORT + 2))"
RPC="http://127.0.0.1:${RPC_PORT}"
SO="$ROOT/protocol/target/deploy/cusp.so"
# The localnet program keypair is not in the repository (protocol/keys/README.md). With it, runs deploy through
# scripts/deploy.sh; without it, the program is loaded at genesis at its fixed localnet id.
PROGRAM_KEY="$ROOT/protocol/keys/cusp-program-keypair.json"
LOCAL_PROGRAM_ID="$(sed -n 's/^cusp = "\([1-9A-HJ-NP-Za-km-z]*\)"$/\1/p' "$ROOT/protocol/Anchor.toml" | head -n1)"
VALIDATOR_PID=""
PRELOAD_ARGS=()

say() { printf '\n==> %s\n' "$*"; }

cusp_need() { command -v "$1" >/dev/null 2>&1 || { echo "missing $1: $2" >&2; exit 1; }; }

cusp_check_tools() {
  cusp_need solana-test-validator "install the Solana (Agave) CLI: https://solana.com/docs/intro/installation"
  cusp_need solana "install the Solana (Agave) CLI"
  cusp_need solana-keygen "install the Solana (Agave) CLI"
  cusp_need node "install Node.js 22+"
  cusp_need npm "install Node.js 22+"
  cusp_need curl "install curl"
}

# cusp_check_ports PORT...
cusp_check_ports() {
  local p
  for p in "$@"; do
    if lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then
      echo "port $p is in use; set CUSP_RPC_PORT / CUSP_FAUCET_PORT / CUSP_GATEWAY_PORT / CUSP_GOSSIP_PORT / CUSP_STUB_PORT / CUSP_NODE_PORT to free ports" >&2
      exit 1
    fi
  done
}

# cusp_build_if_needed FORCE(0|1): also rebuilds when the .so is older than the program source.
cusp_build_if_needed() {
  if [ "$1" = 1 ] || [ ! -f "$SO" ] || [ -n "$(find "$ROOT/protocol/programs/cusp/src" "$ROOT/protocol/programs/cusp/Cargo.toml" -newer "$SO" -print -quit)" ]; then
    say "Building the CUSP program"
    "$ROOT/protocol/scripts/build.sh"
  fi
}

cusp_install_node_deps() {
  local pkg
  for pkg in sdk gateway; do
    if [ ! -d "$ROOT/$pkg/node_modules" ]; then
      say "Installing $pkg dependencies"
      (cd "$ROOT/$pkg" && npm ci --no-audit --no-fund --loglevel=error)
    fi
  done
}

# cusp_prepare_program RUN_DIR: creates the run's deployer key (ADMIN), which becomes the program's upgrade
# authority. Without the localnet program keypair it also sets PRELOAD_ARGS, so cusp_start_validator loads the built
# program at genesis at its fixed id with that upgrade authority. Call it before cusp_start_validator.
cusp_prepare_program() {
  local dir="$1"
  mkdir -p "$dir/keys"
  ADMIN="$dir/keys/admin.json"
  solana-keygen new --no-bip39-passphrase --silent --force --outfile "$ADMIN" >/dev/null
  PRELOAD_ARGS=()
  if [ ! -f "$PROGRAM_KEY" ]; then
    [ -n "$LOCAL_PROGRAM_ID" ] || { echo "could not read the localnet program id from protocol/Anchor.toml" >&2; exit 1; }
    PRELOAD_ARGS=(--upgradeable-program "$LOCAL_PROGRAM_ID" "$SO" "$(solana-keygen pubkey "$ADMIN")")
  fi
}

# cusp_start_validator RUN_DIR [EXTRA_VALIDATOR_ARGS...]: a fresh ledger on 127.0.0.1, waits until healthy.
# Extra arguments go to solana-test-validator as is (for example --bpf-program or --account), after the program
# preload cusp_prepare_program set up, if any. Sets VALIDATOR_PID.
cusp_start_validator() {
  local dir="$1" i
  shift
  mkdir -p "$dir/logs"
  say "Starting solana-test-validator on $RPC (ledger in $dir/ledger)"
  # Keep enough history for apps that read program events (the default 10k shreds lasts a few minutes).
  solana-test-validator --reset --quiet \
    --ledger "$dir/ledger" \
    --limit-ledger-size "${CUSP_LEDGER_SHREDS:-2000000}" \
    --bind-address 127.0.0.1 \
    --rpc-port "$RPC_PORT" \
    --faucet-port "$FAUCET_PORT" \
    --gossip-port "$GOSSIP_PORT" \
    --dynamic-port-range "$DYN_PORTS" \
    ${PRELOAD_ARGS[@]+"${PRELOAD_ARGS[@]}"} \
    "$@" \
    >"$dir/logs/validator.log" 2>&1 &
  VALIDATOR_PID=$!
  for i in $(seq 1 120); do
    if curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$RPC" 2>/dev/null | grep -q '"ok"'; then
      echo "validator is up ($(solana --url "$RPC" cluster-version 2>/dev/null || echo unknown version))"
      return 0
    fi
    if ! kill -0 "$VALIDATOR_PID" 2>/dev/null; then
      echo "validator exited; last lines of its log:" >&2
      tail -20 "$dir/logs/validator.log" >&2
      exit 1
    fi
    sleep 0.5
  done
  echo "validator did not become healthy in 60s" >&2
  exit 1
}

cusp_stop_validator() {
  if [ -n "$VALIDATOR_PID" ] && kill -0 "$VALIDATOR_PID" 2>/dev/null; then
    kill "$VALIDATOR_PID" 2>/dev/null || true
    wait "$VALIDATOR_PID" 2>/dev/null || true
  fi
}

# cusp_deploy RUN_DIR: funds the deployer key from cusp_prepare_program. With the localnet program keypair it deploys
# the program at its fixed local id through scripts/deploy.sh, the same path a real launch takes; without it the
# program is already loaded at genesis, and this checks its upgrade authority. Either way the deployer is the initial
# upgrade authority, so it is the only key that can initialize the config.
cusp_deploy() {
  local dir="$1"
  mkdir -p "$dir/logs"
  [ -n "${ADMIN:-}" ] && [ -f "$ADMIN" ] || { echo "call cusp_prepare_program before cusp_start_validator" >&2; exit 1; }
  solana airdrop 100 "$(solana-keygen pubkey "$ADMIN")" --url "$RPC" --commitment confirmed >/dev/null
  if [ -f "$PROGRAM_KEY" ]; then
    say "Deploying the program"
    "$ROOT/scripts/deploy.sh" program --url "$RPC" --keypair "$ADMIN" --program-keypair "$PROGRAM_KEY" --so "$SO" \
      2>&1 | tee "$dir/logs/deploy.log"
  else
    say "Program loaded at genesis (no localnet program keypair; see protocol/keys/README.md)"
    "$ROOT/scripts/deploy.sh" show --url "$RPC" --keypair "$ADMIN" 2>&1 | tee "$dir/logs/deploy.log"
  fi
}
