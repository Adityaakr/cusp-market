#!/usr/bin/env bash
# CUSP indexer end to end (the M8 gate) on a throwaway local validator:
#   Yellowstone gRPC geyser plugin (built for this machine's Agave) -> cusp-indexer (Carbon) -> a private Postgres.
#   1. The full market cycle (scripts/e2e.sh's cycle) runs with the gateway reading every list through the indexer and
#      getProgramAccounts disabled in the gateway: zero getProgramAccounts from the app.
#   2. Mid-cycle, the ingest process is killed (SIGKILL) and restarted later: it resumes from its durable cursor and
#      the plugin replays the gap (from_slot).
#   3. After the cycle: drift 0 (every CUSP account, byte for byte, against RPC getProgramAccounts at the same slot),
#      and every SDK list call returns the same through the indexer as through RPC.
#
#   scripts/indexer-e2e.sh [--build]
#
# Needs: the Solana (Agave) 4.1.x CLI, Node 22+, Rust (cargo), PostgreSQL 14+ client and server binaries (initdb,
# pg_ctl), git. The Yellowstone plugin is built once into ${CUSP_CACHE:-~/.cache/cusp} from rpcpool/yellowstone-grpc
# tag YS_TAG below, with its Agave crates pinned to this validator's exact version (a Geyser plugin must match it).
# Environment: as scripts/e2e.sh (CUSP_RPC_PORT ...), plus CUSP_PG_PORT (55432), CUSP_GRPC_PORT (10000),
# CUSP_INDEXER_PORT (18787), CUSP_GAP_AT (seconds into the cycle, 40), CUSP_GAP_SECS (12), CUSP_MID_CHECK_AFTER
# (seconds after the restart to check drift and reads while blocks, channels and listings are live, 15), CUSP_RUN_DIR,
# CARGO_TARGET_DIR (where the indexer builds; default indexer/target).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/local-validator.sh"

YS_TAG='v14.2.4+solana.4.1.0'
RUN_DIR="${CUSP_RUN_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/cusp-indexer-e2e.XXXXXX")}"
CACHE="${CUSP_CACHE:-$HOME/.cache/cusp}"
PG_PORT="${CUSP_PG_PORT:-55432}"
GRPC_PORT="${CUSP_GRPC_PORT:-10000}"
INDEXER_PORT="${CUSP_INDEXER_PORT:-18787}"
GAP_AT="${CUSP_GAP_AT:-40}"
GAP_SECS="${CUSP_GAP_SECS:-12}"
MID_AFTER="${CUSP_MID_CHECK_AFTER:-15}"
INDEXER="http://127.0.0.1:${INDEXER_PORT}"
DB="postgres://cusp@127.0.0.1:${PG_PORT}/cusp"
BUILD=0
for a in "$@"; do
  case "$a" in
    --build) BUILD=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

cusp_check_tools
cusp_need cargo "install Rust: https://rustup.rs"
cusp_need initdb "install PostgreSQL (for example: brew install postgresql@17)"
cusp_need pg_ctl "install PostgreSQL"
cusp_need psql "install PostgreSQL"
cusp_need git "install git"
# shellcheck disable=SC2086
cusp_check_ports "$RPC_PORT" "$((RPC_PORT + 1))" "$FAUCET_PORT" "$GATEWAY_PORT" "$GOSSIP_PORT" $SERVICE_PORTS "$PG_PORT" "$GRPC_PORT" "$INDEXER_PORT"
mkdir -p "$RUN_DIR/keys" "$RUN_DIR/logs"

SERVE_PID=""
INGEST_PID=""
PG_STARTED=0
cleanup() {
  local code=$?
  trap - EXIT INT TERM
  for p in "$INGEST_PID" "$SERVE_PID"; do
    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then kill "$p" 2>/dev/null || true; wait "$p" 2>/dev/null || true; fi
  done
  cusp_stop_validator
  if [ "$PG_STARTED" = 1 ]; then pg_ctl -D "$RUN_DIR/pg" -m fast stop >/dev/null 2>&1 || true; fi
  if [ "$code" -eq 0 ] && [ "${CUSP_KEEP_LEDGER:-0}" != "1" ]; then rm -rf "$RUN_DIR/ledger" "$RUN_DIR/pg"; fi
  echo "run directory: $RUN_DIR"
  exit "$code"
}
trap cleanup EXIT INT TERM

# ---------------------------------------------------------------- the Yellowstone plugin for this validator
AGAVE="$(solana-test-validator --version | awk '{print $2}')"
case "$AGAVE" in
  4.1.*) ;;
  *) echo "this script pins Yellowstone $YS_TAG, which targets Agave 4.1.x; this validator is $AGAVE" >&2; exit 1 ;;
esac
case "$(uname -s)" in Darwin) LIBEXT=dylib ;; *) LIBEXT=so ;; esac
YS_DIR="$CACHE/yellowstone-grpc-${YS_TAG%%+*}-agave-$AGAVE"
PLUGIN="$YS_DIR/target/release/libyellowstone_grpc_geyser.$LIBEXT"
if [ ! -f "$PLUGIN" ]; then
  say "Building the Yellowstone gRPC plugin $YS_TAG for Agave $AGAVE (once; cached in $YS_DIR)"
  rm -rf "$YS_DIR/src"
  mkdir -p "$YS_DIR"
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$YS_TAG" https://github.com/rpcpool/yellowstone-grpc "$YS_DIR/src"
  # The tag pins its Agave crates to =4.1.0; a Geyser plugin must be built against the validator it loads into.
  sed -i.bak "s/\"=4\\.1\\.0\"/\"=$AGAVE\"/g" "$YS_DIR/src/Cargo.toml"
  (cd "$YS_DIR/src" && cargo update --quiet -p agave-geyser-plugin-interface -p solana-account-decoder -p solana-storage-proto \
    -p solana-transaction-context -p solana-transaction-status \
    && CARGO_TARGET_DIR="$YS_DIR/target" cargo build --release --quiet -p yellowstone-grpc-geyser)
fi
echo "plugin: $PLUGIN"

# ---------------------------------------------------------------- the indexer
say "Building cusp-indexer"
(cd "$ROOT/indexer" && cargo build --release --quiet)
BIN="${CARGO_TARGET_DIR:-$ROOT/indexer/target}/release/cusp-indexer"

# ---------------------------------------------------------------- a private Postgres
say "Starting a private Postgres on 127.0.0.1:$PG_PORT"
initdb -D "$RUN_DIR/pg" -U cusp --auth=trust -E UTF8 >"$RUN_DIR/logs/initdb.log"
pg_ctl -D "$RUN_DIR/pg" -o "-p $PG_PORT -c listen_addresses=127.0.0.1 -k $RUN_DIR/pg" -l "$RUN_DIR/logs/postgres.log" -w start >/dev/null
PG_STARTED=1
psql -h 127.0.0.1 -p "$PG_PORT" -U cusp -d postgres -qc 'CREATE DATABASE cusp' >/dev/null
sql() { psql -h 127.0.0.1 -p "$PG_PORT" -U cusp -d cusp -Atqc "$1"; }

# ---------------------------------------------------------------- validator with the plugin, program, indexer
cusp_build_if_needed "$BUILD"
cusp_install_node_deps
cat >"$RUN_DIR/geyser.json" <<EOF
{
  "libpath": "$PLUGIN",
  "log": { "level": "info" },
  "grpc": { "address": "127.0.0.1:$GRPC_PORT", "replay_stored_slots": 1500, "channel_capacity": "100_000", "unary_concurrency_limit": 100 }
}
EOF
cusp_prepare_program "$RUN_DIR"
cusp_start_validator "$RUN_DIR" --geyser-plugin-config "$RUN_DIR/geyser.json"
cusp_deploy "$RUN_DIR"

# Debug logs record every applied write and cursor advance, so a failed run can be replayed from the logs.
export RUST_LOG="${RUST_LOG:-info,cusp_indexer=debug}"
start_ingest() {
  "$BIN" ingest --db "$DB" --grpc "http://127.0.0.1:$GRPC_PORT" --rpc "$RPC" >"$RUN_DIR/logs/indexer-ingest-$1.log" 2>&1 &
  INGEST_PID=$!
}
say "Starting cusp-indexer (read API on $INDEXER, ingest separate)"
"$BIN" serve --db "$DB" --listen "127.0.0.1:$INDEXER_PORT" >"$RUN_DIR/logs/indexer-serve.log" 2>&1 &
SERVE_PID=$!
start_ingest 1
UP=0
for i in $(seq 1 60); do
  if curl -s "$INDEXER/v1/health" 2>/dev/null | grep -q '"slot":[0-9]'; then UP=1; break; fi
  sleep 0.5
done
if [ "$UP" != 1 ]; then
  echo "the indexer did not come up; last lines of its logs:" >&2
  tail -5 "$RUN_DIR/logs/indexer-serve.log" "$RUN_DIR/logs/indexer-ingest-1.log" >&2
  exit 1
fi
curl -s "$INDEXER/v1/health"; echo

# ---------------------------------------------------------------- the cycle, through the indexer, with a gap
say "Running the market cycle: gateway reads through the indexer, getProgramAccounts disabled in the gateway"
(cd "$ROOT/gateway" && CUSP_INDEXER="$INDEXER" CUSP_FORBID_GPA=1 node_modules/.bin/tsx src/e2e/cycle.ts \
  --rpc "$RPC" --run-dir "$RUN_DIR" --admin "$ADMIN" --gateway-port "$GATEWAY_PORT" \
  --stub-port "$STUB_PORT" --node-port "$NODE_PORT") >"$RUN_DIR/cycle.log" 2>&1 &
CYCLE_PID=$!

sleep "$GAP_AT"
GAP_CURSOR="$(sql 'SELECT slot FROM cusp_cursor')"
say "Induced gap: killing the ingest process (SIGKILL) at cursor $GAP_CURSOR for ${GAP_SECS}s"
kill -9 "$INGEST_PID"; wait "$INGEST_PID" 2>/dev/null || true
sleep "$GAP_SECS"
RESTART_SLOT="$(solana --url "$RPC" slot --commitment confirmed)"
say "Restarting ingest at chain slot $RESTART_SLOT"
start_ingest 2

sleep "$MID_AFTER"
say "Mid-cycle checks, while the market holds live blocks, channels and listings"
check() { (cd "$ROOT/gateway" && node_modules/.bin/tsx src/indexer/check.ts "$1" --rpc "$RPC" --indexer "$INDEXER" --out "$RUN_DIR/$2"); }
set +e
check reconcile drift-mid.json; MID_DRIFT=$?
check parity parity-mid.json; MID_PARITY=$?
set -e

set +e
wait "$CYCLE_PID"
CYCLE_CODE=$?
set -e
tail -3 "$RUN_DIR/cycle.log"
if [ "$CYCLE_CODE" != 0 ]; then
  WHY="exit $CYCLE_CODE"
  if [ "$CYCLE_CODE" -gt 128 ]; then WHY="killed by SIG$(kill -l $((CYCLE_CODE - 128)))"; fi
  echo "the market cycle failed with the gateway on the indexer ($WHY; see $RUN_DIR/cycle.log)" >&2
  exit 1
fi

# ---------------------------------------------------------------- checks
say "Checks"
REPLAYED="$(sql "SELECT count(*) FROM cusp_accounts WHERE slot > $GAP_CURSOR AND slot <= $RESTART_SLOT")"
RESUME="$(sql "SELECT from_slot || ' (cursor ' || cursor || ')' FROM cusp_stream_log WHERE event = 'subscribe' ORDER BY id DESC LIMIT 1")"
echo "ingest resumed from slot $RESUME; $REPLAYED account rows carry writes made while ingest was down (slots $GAP_CURSOR..$RESTART_SLOT)"
GPA_ERRORS="$(cat "$RUN_DIR"/logs/gateway.log 2>/dev/null | grep -c 'getProgramAccounts is disabled' || true)"
echo "gateway getProgramAccounts attempts: $GPA_ERRORS"
check reconcile drift.json
check parity parity.json
sql "SELECT event, coalesce(cursor::text, '-'), coalesce(from_slot::text, '-'), detail FROM cusp_stream_log ORDER BY id" >"$RUN_DIR/stream-log.txt"

node -e '
const [dir, gapCursor, restart, replayed, resume, gpa] = process.argv.slice(1);
const fs = require("fs");
const read = (f) => JSON.parse(fs.readFileSync(dir + "/" + f, "utf8"));
const [drift, parity, driftMid, parityMid] = ["drift.json", "parity.json", "drift-mid.json", "parity-mid.json"].map(read);
const s = { cycle: "passed with the gateway on the indexer", gatewayGetProgramAccounts: Number(gpa),
  gap: { killedAtCursor: Number(gapCursor), restartedAtSlot: Number(restart), resumedFrom: resume, rowsWrittenDuringGap: Number(replayed) },
  midCycle: { drift: driftMid, parity: parityMid }, end: { drift, parity } };
fs.writeFileSync(dir + "/indexer-e2e-summary.json", JSON.stringify(s, null, 2));
const same = (p) => p.checks.every((c) => c.same);
const ok = drift.drift === 0 && driftMid.drift === 0 && same(parity) && same(parityMid) && Number(gpa) === 0 && Number(replayed) > 0;
console.log(ok ? "PASS: zero getProgramAccounts from the gateway, gap replayed, drift 0 mid-cycle and at the end, reads identical" : "FAIL");
process.exit(ok ? 0 : 1);
' "$RUN_DIR" "$GAP_CURSOR" "$RESTART_SLOT" "$REPLAYED" "$RESUME" "$GPA_ERRORS"
